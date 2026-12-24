import type {
  CollectionAfterChangeHook,
  CollectionBeforeDeleteHook,
  CollectionConfig,
  Payload,
  PayloadRequest,
} from 'payload'

import { hasAnyTenantRole, isSuperAdmin, type MissionControlUser } from './access'
import { hasAuditLog, writeAuditLog } from './audit-log'
import { ORDER_SYSTEM_CONTEXT } from './orders'

/**
 * Audit entries for the privileged actions beyond view-as (S-122, L-10): job approval, role
 * changes, deletes and mark-paid.
 *
 * What goes in `detail`: ids, statuses and role names only. Never an email, a name, a message
 * body, a token or a password. A row is written inside the action's own transaction, so it
 * never outlives an action that rolled back. When the host has no audit log, every function
 * here does nothing.
 *
 * Rejection (PJ-124) writes its own entry; it is not recorded here.
 */

/** Machine names of the entries written here. */
export const AUDIT_ACTIONS = {
  jobApprove: 'job.approve',
  jobDelete: 'job.delete',
  orderMarkPaid: 'order.mark-paid',
  organisationDelete: 'organisation.delete',
  userRoleChange: 'user.role-change',
} as const

type ID = number | string
type Doc = Record<string, unknown>

const STAFF_TENANT_ROLES = ['tenant-admin', 'editor'] as const

const idOf = (value: unknown): ID | null => {
  if (value === null || value === undefined) return null
  if (typeof value === 'object') return idOf((value as { id?: unknown }).id)
  return typeof value === 'number' || typeof value === 'string' ? value : null
}

const actorOf = (req: Partial<PayloadRequest> | undefined): MissionControlUser | null =>
  (req?.user as MissionControlUser | null | undefined) ?? null

/** Staff: a super admin, or an admin or editor of any site. Seekers and employers are not. */
const isStaff = (user: MissionControlUser | null): user is MissionControlUser =>
  user !== null && (isSuperAdmin(user) || hasAnyTenantRole(user, STAFF_TENANT_ROLES))

/** Write one entry in the request's transaction. A missing log or actor is a quiet no-op. */
export const recordAdminAction = async ({
  action,
  actor: givenActor,
  detail,
  payload,
  req,
  targetID,
  tenantID,
}: {
  action: string
  /** Who did it, when it is not `req.user` (an action called with an explicit user). */
  actor?: MissionControlUser | null
  detail?: Record<string, unknown>
  payload: Payload
  req: Partial<PayloadRequest>
  targetID?: ID | null
  tenantID?: ID | null
}): Promise<void> => {
  const actor = givenActor ?? actorOf(req)
  if (actor?.id === undefined || !hasAuditLog(payload)) return

  await writeAuditLog({
    entry: {
      action,
      actorID: actor.id,
      detail: detail ?? {},
      ...(targetID === null || targetID === undefined ? {} : { targetID }),
      ...(tenantID === null || tenantID === undefined ? {} : { tenantID }),
    },
    payload,
    req: req as PayloadRequest,
  })
}

type Membership = { role: string | null; tenant: ID | null }

const membershipsOf = (doc: Doc | undefined): Membership[] =>
  ((doc?.tenants as { role?: unknown; tenant?: unknown }[] | null | undefined) ?? [])
    .map((row) => ({
      role: typeof row?.role === 'string' ? row.role : null,
      tenant: idOf(row?.tenant),
    }))
    .sort((a, b) => `${a.tenant}:${a.role}`.localeCompare(`${b.tenant}:${b.role}`))

const roleOf = (doc: Doc | undefined): string | null => (typeof doc?.role === 'string' ? doc.role : null)

/**
 * Users `afterChange`: a staff member changes someone's global role or tenant memberships.
 * Updates only, and only by staff, so a seeker's own sign-up and profile edits are not logged.
 */
export const auditRoleChange: CollectionAfterChangeHook = async ({ doc, operation, previousDoc, req }) => {
  if (operation !== 'update' || !isStaff(actorOf(req))) return doc

  const before = { memberships: membershipsOf(previousDoc as Doc), role: roleOf(previousDoc as Doc) }
  const after = { memberships: membershipsOf(doc as Doc), role: roleOf(doc as Doc) }
  if (JSON.stringify(before) === JSON.stringify(after)) return doc

  await recordAdminAction({
    action: AUDIT_ACTIONS.userRoleChange,
    detail: { after, before },
    payload: req.payload,
    req,
    targetID: (doc as Doc).id as ID,
  })

  return doc
}

/**
 * Orders `afterChange`: a staff member marks an order paid. Checkout (which pays as the buyer),
 * credit and free orders, and the payment sync (system code with no user) are not "mark paid".
 */
export const auditMarkPaid: CollectionAfterChangeHook = async ({ doc, operation, previousDoc, req }) => {
  const order = doc as Doc
  if (operation !== 'update' || order.status !== 'paid' || (previousDoc as Doc | undefined)?.status === 'paid') {
    return doc
  }
  if (req.context?.[ORDER_SYSTEM_CONTEXT] || !isStaff(actorOf(req))) return doc

  await recordAdminAction({
    action: AUDIT_ACTIONS.orderMarkPaid,
    detail: { from: (previousDoc as Doc | undefined)?.status ?? null, to: 'paid' },
    payload: req.payload,
    req,
    targetID: order.id as ID,
    tenantID: idOf(order.tenant),
  })

  return doc
}

/**
 * `beforeDelete` for a collection whose deletes are audited. It runs inside the delete's
 * transaction, and the entry names only the document's id, its tenant and the collection.
 */
export const auditDelete =
  ({ action, collection }: { action: string; collection: string }): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    if (!isStaff(actorOf(req)) || !hasAuditLog(req.payload)) return

    const doc = (await req.payload.findByID({
      collection: collection as never,
      depth: 0,
      disableErrors: true,
      id,
      overrideAccess: true,
      req,
      select: { tenant: true } as never,
    })) as Doc | null

    await recordAdminAction({
      action,
      detail: { collection },
      payload: req.payload,
      req,
      targetID: id,
      tenantID: idOf(doc?.tenant),
    })
  }

/** The users collection with role and membership changes audited. */
export const withAuditedRoleChanges = (collection: CollectionConfig): CollectionConfig => ({
  ...collection,
  hooks: { ...collection.hooks, afterChange: [...(collection.hooks?.afterChange ?? []), auditRoleChange] },
})

/** A collection whose deletes are audited. */
export const withAuditedDeletes = (collection: CollectionConfig, action: string): CollectionConfig => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    beforeDelete: [...(collection.hooks?.beforeDelete ?? []), auditDelete({ action, collection: collection.slug })],
  },
})
