import {
  commitTransaction,
  type CollectionConfig,
  createPayloadRequest,
  Forbidden,
  initTransaction,
  killTransaction,
  type CollectionSlug,
  type Endpoint,
  type Payload,
  type PayloadRequest,
} from 'payload'

import { getUserTenantIDsByRole, isSuperAdmin, type MissionControlUser } from './access'
import { hasAuditLog, writeAuditLog } from './audit-log'
import { adjustCredits, balanceFor } from './credits'
import { ORDER_SYSTEM_CONTEXT } from './orders'
import { DEFAULT_PAYLOAD_JOBS_SLUGS, type PayloadJobsCollectionSlugs } from './slugs'

/**
 * Merge two organisations (PJ-29, S-064). A site manager picks a flagged duplicate and the
 * organisation to keep. Everything the duplicate owned moves to the one that stays:
 *
 * - its jobs (and the company name shown on them, when that was the duplicate's own name),
 * - its members (an owner becomes a member, unless the target has no owner at all),
 * - its orders,
 * - its credits: the credit ledger is append-only, so the balance moves as two adjustment rows
 *   (minus on the duplicate, plus on the target) rather than by editing history,
 *
 * and both flags are cleared. The duplicate is kept, not deleted, because its orders and ledger
 * rows still point at it: it is hidden (`pageEnabled` off) and `mergedInto` names the survivor so
 * its old page can redirect. The whole merge is one transaction and writes one audit row.
 */

export const MERGE_CSRF_HEADER = 'x-mc-merge-organisations'
export const MERGE_CSRF_VALUE = 'confirm'

/** Import-map path for the admin button (see `exports/client.ts`). */
export const MERGE_ORGANISATIONS_BUTTON_PATH =
  '@mission-control/payload-jobs/client#MergeOrganisationsButton'

export class MergeError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, message: string, status = 400) {
    super(message)
    this.name = 'MergeError'
    this.code = code
    this.status = status
  }
}

type ID = number | string

export type MergeOrganisationsArgs = {
  /** Who ran it: the site manager, or (for an approved join request) the existing owner. */
  actorID: ID
  /** `staff` from the admin, `join-request` when the existing owner approved by email. */
  via?: 'join-request' | 'staff'
  payload: Payload
  /** Share a request's transaction; without it the merge opens its own. */
  req?: PayloadRequest
  /** The duplicate: its jobs, members, orders and credits move. */
  sourceID: ID
  slugs?: PayloadJobsCollectionSlugs
  /** The organisation that stays. */
  targetID: ID
  usersSlug?: string
}

export type MergeOrganisationsResult = {
  creditsMoved: number
  jobs: number
  members: number
  orders: number
  source: ID
  target: ID
  tenant: ID | null
}

const idOf = (value: unknown): ID | null => {
  if (value === null || value === undefined) return null
  if (typeof value === 'object') return (value as { id?: ID }).id ?? null

  return value as ID
}

const creditNote = (what: string): string => `Merged organisations: ${what}`.slice(0, 500)

const PAGE = 100
/** A merge that cannot finish in this many pages has a loop in it. */
const MAX_PAGES = 1000

/** Update every document matching `where` in pages, always reading page 1 as rows leave the filter. */
const forEachDoc = async (
  req: PayloadRequest,
  collection: string,
  where: Record<string, unknown>,
  visit: (doc: Record<string, unknown> & { id: ID }) => Promise<void>,
): Promise<number> => {
  let count = 0
  let previousFirst: ID | null = null

  for (let page = 0; page < MAX_PAGES; page++) {
    const { docs } = await req.payload.find({
      collection: collection as CollectionSlug,
      depth: 0,
      limit: PAGE,
      overrideAccess: true,
      page: 1,
      req,
      where: where as never,
    })
    if (docs.length === 0) return count

    // The same first row twice means the update did not take it out of the filter.
    const first = (docs[0] as { id: ID }).id
    if (previousFirst !== null && String(previousFirst) === String(first)) {
      throw new MergeError('merge_incomplete', 'The merge did not finish; nothing was changed.', 500)
    }
    previousFirst = first

    for (const doc of docs) await visit(doc as unknown as Record<string, unknown> & { id: ID })
    count += docs.length
  }

  throw new MergeError('merge_incomplete', 'The merge did not finish; nothing was changed.', 500)
}

const mergeInTransaction = async (
  args: MergeOrganisationsArgs & { req: PayloadRequest },
): Promise<MergeOrganisationsResult> => {
  const { actorID, payload, req, sourceID, targetID, via = 'staff' } = args
  const slugs = args.slugs ?? DEFAULT_PAYLOAD_JOBS_SLUGS
  const usersSlug = args.usersSlug ?? 'users'

  if (String(sourceID) === String(targetID)) {
    throw new MergeError('same_organisation', 'Pick a different organisation to merge into.')
  }

  const load = async (id: ID) =>
    (await payload.findByID({
      collection: slugs.organisations as CollectionSlug,
      depth: 0,
      disableErrors: true,
      id,
      overrideAccess: true,
      req,
    })) as null | (Record<string, unknown> & { id: ID })

  const source = await load(sourceID)
  const target = await load(targetID)
  if (!source || !target) throw new MergeError('not_found', 'That organisation does not exist.', 404)

  const sourceTenant = idOf(source.tenant)
  const targetTenant = idOf(target.tenant)
  if (String(sourceTenant) !== String(targetTenant)) {
    throw new MergeError('different_tenants', 'Organisations can only be merged within one site.')
  }
  if (idOf(source.mergedInto) !== null || idOf(target.mergedInto) !== null) {
    throw new MergeError('already_merged', 'One of these organisations has already been merged.', 409)
  }

  const inTenant = sourceTenant === null ? [] : [{ tenant: { equals: sourceTenant } }]
  const targetOwners = await payload.count({
    collection: usersSlug as CollectionSlug,
    overrideAccess: true,
    req,
    where: { and: [{ organisation: { equals: targetID } }, { organisationRole: { equals: 'owner' } }] },
  })
  let targetHasOwner = targetOwners.totalDocs > 0

  // Members first: they decide who may act on the organisation if the rest fails half way.
  const members = await forEachDoc(
    req,
    usersSlug,
    { organisation: { equals: sourceID } },
    async (user) => {
      const wasOwner = user.organisationRole === 'owner'
      const becomesOwner = wasOwner && !targetHasOwner
      if (becomesOwner) targetHasOwner = true

      await payload.update({
        collection: usersSlug as CollectionSlug,
        data: { organisation: targetID, organisationRole: becomesOwner ? 'owner' : 'member' } as never,
        id: user.id,
        overrideAccess: true,
        req,
      })
    },
  )

  const jobs = await forEachDoc(
    req,
    slugs.jobs,
    { and: [...inTenant, { organisation: { equals: sourceID } }] },
    async (job) => {
      const renamed = job.companyName === source.name && typeof target.name === 'string'
      await payload.update({
        collection: slugs.jobs as CollectionSlug,
        data: { organisation: targetID, ...(renamed ? { companyName: target.name } : {}) } as never,
        id: job.id,
        overrideAccess: true,
        req,
      })
    },
  )

  const orders = await forEachDoc(
    req,
    slugs.orders,
    { and: [...inTenant, { organisation: { equals: sourceID } }] },
    async (order) => {
      await payload.update({
        collection: slugs.orders as CollectionSlug,
        context: { [ORDER_SYSTEM_CONTEXT]: true },
        data: { organisation: targetID } as never,
        id: order.id,
        overrideAccess: true,
        req,
      })
    },
  )

  // The ledger is append-only (even for system code), so the balance moves as a pair of
  // adjustments. Each row says where the credits came from and went to.
  let creditsMoved = 0
  if ((payload.collections as Record<string, unknown>)[slugs.creditLedger]) {
    const balance = await balanceFor({ organisation: sourceID, payload, req })
    if (balance !== 0) {
      await adjustCredits({
        delta: -balance,
        idempotencyKey: `merge:${sourceID}:${targetID}:out`,
        note: creditNote(`moved to ${String(target.name ?? targetID)}`),
        organisation: sourceID,
        payload,
        req,
      })
      await adjustCredits({
        delta: balance,
        idempotencyKey: `merge:${sourceID}:${targetID}:in`,
        note: creditNote(`moved from ${String(source.name ?? sourceID)}`),
        organisation: targetID,
        payload,
        req,
      })
      creditsMoved = balance
    }
  }

  // The duplicate stays as a hidden record that names the survivor; both flags are resolved.
  await payload.update({
    collection: slugs.organisations as CollectionSlug,
    data: { listingRequested: false, mergedInto: targetID, pageEnabled: false, possibleDuplicate: false } as never,
    id: sourceID,
    overrideAccess: true,
    req,
  })
  if (target.possibleDuplicate === true) {
    await payload.update({
      collection: slugs.organisations as CollectionSlug,
      data: { possibleDuplicate: false } as never,
      id: targetID,
      overrideAccess: true,
      req,
    })
  }

  if (hasAuditLog(payload)) {
    await writeAuditLog({
      entry: {
        action: 'organisation.merge',
        actorID,
        detail: { creditsMoved, jobs, members, orders, source: sourceID, target: targetID, via },
        targetID,
        ...(targetTenant !== null ? { tenantID: targetTenant } : {}),
      },
      payload,
      req,
    })
  }

  return { creditsMoved, jobs, members, orders, source: sourceID, target: targetID, tenant: targetTenant }
}

/** Run the merge in one transaction: it all happens, or none of it does. */
export const mergeOrganisations = async (
  args: MergeOrganisationsArgs,
): Promise<MergeOrganisationsResult> => {
  const req = args.req ?? (await createPayloadRequest({ payload: args.payload }))
  const started = await initTransaction(req)

  try {
    const result = await mergeInTransaction({ ...args, req })
    if (started) await commitTransaction(req)

    return result
  } catch (error) {
    if (started) await killTransaction(req)
    throw error
  }
}

/**
 * Who may merge in `tenantID`: a super admin, or a tenant admin (site manager) of that tenant.
 * Never while viewing as another user (PJ-119).
 */
export const canMergeOrganisations = (
  user: MissionControlUser | null | undefined,
  tenantID: ID | null,
): boolean => {
  if (!user || (user as { _viewAs?: unknown })._viewAs) return false
  if (isSuperAdmin(user)) return true
  if (tenantID === null) return false

  return getUserTenantIDsByRole(user, ['tenant-admin']).some((id) => String(id) === String(tenantID))
}

export type MergeOrganisationsEndpointOptions = {
  slugs?: PayloadJobsCollectionSlugs
  usersSlug?: string
}

const errorJSON = (code: string, message: string, status: number): Response =>
  Response.json({ error: { code, message } }, { status })

/** `POST /api/<organisations>/:id/merge` with `{ targetId }`: merge organisation `:id` into it. */
export const mergeOrganisationsEndpoint = (options: MergeOrganisationsEndpointOptions = {}): Endpoint => ({
  handler: async (req) => {
    const slugs = options.slugs ?? DEFAULT_PAYLOAD_JOBS_SLUGS
    const sourceID = req.routeParams?.id as ID | undefined
    const actor = req.user as MissionControlUser | null | undefined

    if (!actor) return errorJSON('not_authenticated', 'Not signed in.', 401)
    // A cross-site form cannot set this header without a CORS preflight.
    if (req.headers.get(MERGE_CSRF_HEADER) !== MERGE_CSRF_VALUE) throw new Forbidden(req.t)
    if (sourceID === undefined) return errorJSON('invalid_request', 'An organisation id is required.', 400)

    const body = (await req.json?.().catch(() => null)) as null | { targetId?: unknown }
    const targetID = body?.targetId
    if (typeof targetID !== 'string' && typeof targetID !== 'number') {
      return errorJSON('invalid_request', 'Pick the organisation to merge into.', 400)
    }

    const source = (await req.payload
      .findByID({
        collection: slugs.organisations as CollectionSlug,
        depth: 0,
        disableErrors: true,
        id: sourceID,
        overrideAccess: true,
        req,
      })
      .catch(() => null)) as null | { id: ID; tenant?: unknown }
    if (!source) return errorJSON('not_found', 'That organisation does not exist.', 404)

    if (!canMergeOrganisations(actor, idOf(source.tenant))) throw new Forbidden(req.t)

    try {
      const result = await mergeOrganisations({
        actorID: (actor as { id: ID }).id,
        payload: req.payload,
        req,
        slugs,
        sourceID: source.id,
        targetID,
        usersSlug: options.usersSlug,
      })

      return Response.json(result)
    } catch (error) {
      if (error instanceof MergeError) return errorJSON(error.code, error.message, error.status)
      throw error
    }
  },
  method: 'post',
  path: '/:id/merge',
})

/**
 * Add "Merge organisations" to the organisations collection: the endpoint and the admin button.
 * No fields are added, so this changes no schema.
 */
export const withMergeOrganisations = (
  collection: CollectionConfig,
  options: MergeOrganisationsEndpointOptions = {},
): CollectionConfig => ({
  ...collection,
  admin: {
    ...collection.admin,
    components: {
      ...collection.admin?.components,
      edit: {
        ...collection.admin?.components?.edit,
        beforeDocumentControls: [
          ...(collection.admin?.components?.edit?.beforeDocumentControls ?? []),
          { path: MERGE_ORGANISATIONS_BUTTON_PATH },
        ],
      },
    },
  },
  endpoints:
    collection.endpoints === false
      ? false
      : [...(collection.endpoints ?? []), mergeOrganisationsEndpoint(options)],
})
