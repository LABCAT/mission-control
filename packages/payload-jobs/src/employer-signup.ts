import {
  commitTransaction,
  createPayloadRequest,
  Forbidden,
  initTransaction,
  killTransaction,
  type CollectionSlug,
  type Endpoint,
  type Payload,
  type PayloadRequest,
} from 'payload'

import {
  ACCOUNT_SIGNUP_CONTEXT,
  sendWelcomeEmail,
  AccountAuthError,
  accountResponse,
  enforceRateLimit,
  ERRORS,
  findUserByEmail,
  normaliseEmail,
  publicUser,
  readBody,
  resolveAccountTenant,
  resolveAccountUser,
  resolveOptions,
  tenantSiteURL,
  type AccountAuthOptions,
  type AccountTenant,
  type RawUser,
  type ResolvedOptions,
} from './account-auth'
import { issueSession, sessionSeconds } from './account-sessions'
import { getTenantRole, getUserOrganisationID, type MissionControlUser } from './access'
import { hasAuditLog, writeAuditLog } from './audit-log'
import { confirmUserAddress } from './account-verified'
import { sendTemplate } from './email-engine/send'
import {
  isDisposableEmail,
  normaliseOrganisationName,
  organisationSlugOf,
} from './employer-signup-rules'
import {
  ORGANISATION_KINDS,
  readEmployerSignupSettings,
  type EmployerSignupSettings,
  type OrganisationKind,
} from './employer-signup-settings'
import { FORM_HONEYPOT_FIELD } from './forms'
import { atomicKV } from './kv-atomic'
import { mergeOrganisations, MergeError } from './merge-organisations'
import {
  checkTurnstile,
  issueSignInCode,
  requestIP,
  safeReturnPath,
  SIGN_IN_CODE_TTL_SECONDS,
  SIGN_IN_RESEND_SECONDS,
} from './sign-in'
import { DEFAULT_PAYLOAD_JOBS_SLUGS, type PayloadJobsCollectionSlugs } from './slugs'
import { assertNotViewingAs } from './view-as'

/**
 * Employer sign-up (PJ-29). The "Post a job" form creates the user and their organisation in one
 * request and the user is its OWNER. Nobody is ever refused for having a name that matches
 * another organisation: the organisation is created, flagged as a possible duplicate, and the
 * existing owner is asked whether the newcomer may join. Colleagues join by an owner's invite.
 *
 * Endpoints, all on the tenants collection (`/api/tenants/:slug/...`), site key required:
 *
 * - `POST employer-signup` - the sign-up. Always answers 202 with the same body, whether or not
 *   the address already has an account, so it cannot be used to probe addresses. The sign-in
 *   code of PJ-109 is emailed and verifies the address.
 * - `GET  organisation/members`, `POST organisation/members/:id/remove`,
 *   `POST organisation/members/:id/permissions` - the owner manages members.
 * - `GET  organisation/invites`, `POST organisation/invites`,
 *   `POST organisation/invites/:id/revoke` - the owner's invites.
 * - `POST organisation/invites/accept` - the invitee, with the emailed token.
 * - `POST organisation/join-requests/respond` - the existing owner approves or denies, with the
 *   emailed token.
 *
 * Invites and join requests live in `payload.kv` (no table): a token's hash is the lookup, the
 * record is spent once and expires. A merge (`merge-organisations.ts`) does what an approval
 * means: the requester, their jobs and anything else they have move into the existing
 * organisation.
 */

export const EMPLOYER_SIGNUP_PATH = '/:slug/employer-signup'
export const ORGANISATION_PATH = '/:slug/organisation'

export const INVITE_EVENT = 'organisation-invite'
export const JOIN_REQUEST_EVENT = 'organisation-join-request'
export const DUPLICATE_EVENT = 'organisation-possible-duplicate'

/** Open invites one organisation may hold, so an owner cannot use the site to mail strangers. */
export const MAX_OPEN_INVITES = 25

const DAY_MS = 24 * 60 * 60 * 1000
const KEY_PREFIX = 'mc:org-request:'
const TOKEN_PREFIX = 'mc:org-token:'

type ID = number | string

export type EmployerSignupOptions = AccountAuthOptions & {
  /** Page on the tenant site that receives an invite link. */
  invitePath?: string
  /** Page on the tenant site that receives a join request's approve and deny links. */
  joinRequestPath?: string
  /**
   * Sends one of this file's emails. Defaults to `sendTemplate` (PJ-50) on the host's Payload.
   * Errors are logged and never fail the action: a sign-up is never blocked by email.
   */
  sendNotification?: (
    event: string,
    doc: Record<string, unknown>,
    context: { tenant: AccountTenant; to: string },
  ) => Promise<unknown>
  slugs?: PayloadJobsCollectionSlugs
}

type Resolved = ResolvedOptions & {
  invitePath: string
  joinRequestPath: string
  notify: NonNullable<EmployerSignupOptions['sendNotification']> | undefined
  slugs: PayloadJobsCollectionSlugs
}

const resolveSignupOptions = (incoming: EmployerSignupOptions): Resolved => ({
  ...resolveOptions(incoming),
  invitePath: incoming.invitePath ?? '/account/accept-invite',
  joinRequestPath: incoming.joinRequestPath ?? '/account/join-request',
  notify: incoming.sendNotification,
  slugs: incoming.slugs ?? DEFAULT_PAYLOAD_JOBS_SLUGS,
})

// ---------------------------------------------------------------------------------------------
// Small helpers

const error = (code: string, message: string, status: number): AccountAuthError =>
  new AccountAuthError({ code, message, status })

const encoder = new TextEncoder()

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

const sha256Hex = async (value: string): Promise<string> =>
  hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))

const randomHex = (bytes: number): string => hex(crypto.getRandomValues(new Uint8Array(bytes)))

const idOf = (value: unknown): ID | null => {
  if (value === null || value === undefined) return null
  if (typeof value === 'object') return (value as { id?: ID }).id ?? null

  return value as ID
}

const sameID = (a: unknown, b: unknown): boolean => a != null && b != null && String(a) === String(b)

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : ''

const fullName = (user: { firstName?: null | string; lastName?: null | string }): string =>
  [user.firstName, user.lastName].filter(Boolean).join(' ').trim()

const settingsOf = (tenant: AccountTenant): EmployerSignupSettings =>
  readEmployerSignupSettings(tenant as unknown as Record<string, unknown>)

const audit = async (
  req: PayloadRequest,
  entry: { action: string; actorID: ID; detail?: Record<string, unknown>; targetID?: ID; tenantID: ID },
): Promise<void> => {
  if (!hasAuditLog(req.payload)) return

  await writeAuditLog({ entry, payload: req.payload, req })
}

/** One email. A failure is logged and swallowed, so the action it belongs to still succeeds. */
const notify = async (
  options: Resolved,
  req: PayloadRequest,
  tenant: AccountTenant,
  event: string,
  doc: Record<string, unknown>,
  to: null | string | undefined,
): Promise<boolean> => {
  if (!to) return false

  try {
    if (options.notify) await options.notify(event, doc, { tenant, to })
    else await sendTemplate(req.payload, event, { ...doc, to }, { tenant: tenant.id, to })

    return true
  } catch (cause) {
    req.payload.logger.error({ err: cause, msg: `employer-signup: could not send ${event}` })

    return false
  }
}

// ---------------------------------------------------------------------------------------------
// Invites and join requests (payload.kv)

type RequestRecord = {
  createdAt: number
  email: string
  expiresAt: number
  id: string
  /** Invite: the owner who sent it. */
  invitedBy?: ID
  kind: 'invite' | 'join-request'
  organisationID: ID
  /** Invite: what the new member may do with credits and purchases. */
  permissions?: { canBuy: boolean; useCredits: boolean }
  /** Join request: the organisation the requester just created, which moves in on approval. */
  requesterOrganisationID?: ID
  requesterUserID?: ID
  tenantID: ID
  tokenHash: string
}

const recordKey = (record: Pick<RequestRecord, 'id' | 'kind' | 'organisationID' | 'tenantID'>): string =>
  `${KEY_PREFIX}${record.kind}:${record.tenantID}:${record.organisationID}:${record.id}`

const tokenKey = async (token: string): Promise<string> => `${TOKEN_PREFIX}${await sha256Hex(`token:${token}`)}`

/** Store a record and return the token that opens it. Only the token's hash is kept. */
const createRecord = async (
  payload: Payload,
  fields: Omit<RequestRecord, 'createdAt' | 'id' | 'tokenHash'>,
): Promise<{ record: RequestRecord; token: string }> => {
  const token = randomHex(32)
  const record: RequestRecord = {
    ...fields,
    createdAt: Date.now(),
    id: randomHex(8),
    tokenHash: await sha256Hex(`token:${token}`),
  }
  const key = recordKey(record)

  await payload.kv.set(key, record)
  await payload.kv.set(await tokenKey(token), { key })

  return { record, token }
}

const dropRecord = async (payload: Payload, record: RequestRecord): Promise<void> => {
  await payload.kv.delete(recordKey(record))
  // The token index is keyed by the token's hash, which is the record's `tokenHash`.
  await payload.kv.delete(`${TOKEN_PREFIX}${record.tokenHash}`)
}

/** Look a record up by its emailed token without spending it. */
const peekRecord = async (
  payload: Payload,
  token: unknown,
  kind: RequestRecord['kind'],
  tenantID: ID,
): Promise<RequestRecord | null> => {
  if (typeof token !== 'string' || token.length < 16 || token.length > 200) return null

  const index = await payload.kv.get<{ key?: string }>(await tokenKey(token))
  const record = typeof index?.key === 'string' ? await payload.kv.get<RequestRecord>(index.key) : null

  if (!record || record.kind !== kind || !sameID(record.tenantID, tenantID)) return null
  if (record.tokenHash !== (await sha256Hex(`token:${token}`))) return null
  if (record.expiresAt <= Date.now()) {
    await dropRecord(payload, record)

    return null
  }

  return record
}

/** Spend a record, once: of any number of simultaneous callers one gets true. */
const spendRecord = async (payload: Payload, record: RequestRecord): Promise<boolean> => {
  const key = recordKey(record)
  const atomic = atomicKV(payload)

  if (atomic) {
    const taken = await atomic.take<RequestRecord>(key, { tokenHash: record.tokenHash })
    if (taken) await payload.kv.delete(`${TOKEN_PREFIX}${record.tokenHash}`)

    return taken !== null
  }

  // No Postgres pool (another adapter): correct one request at a time.
  const still = await payload.kv.get<RequestRecord>(key)
  if (!still) return false
  await dropRecord(payload, record)

  return true
}

/** An organisation's open invites, newest first. */
const openInvites = async (
  payload: Payload,
  tenantID: ID,
  organisationID: ID,
): Promise<RequestRecord[]> => {
  const prefix = `${KEY_PREFIX}invite:${tenantID}:${organisationID}:`
  const now = Date.now()
  const found: RequestRecord[] = []

  for (const key of await payload.kv.keys()) {
    if (!key.startsWith(prefix)) continue

    const record = await payload.kv.get<RequestRecord>(key)
    if (!record) continue
    if (record.expiresAt <= now) {
      await dropRecord(payload, record)
      continue
    }
    found.push(record)
  }

  return [...found].sort((a, b) => b.createdAt - a.createdAt)
}

const publicInvite = (record: RequestRecord) => ({
  canBuy: record.permissions?.canBuy ?? false,
  createdAt: new Date(record.createdAt).toISOString(),
  email: record.email,
  expiresAt: new Date(record.expiresAt).toISOString(),
  id: record.id,
  useCredits: record.permissions?.useCredits ?? true,
})

// ---------------------------------------------------------------------------------------------
// Endpoint plumbing

type HandlerArgs = {
  options: Resolved
  req: PayloadRequest
  tenant: AccountTenant
}

type OwnerHandlerArgs = HandlerArgs & {
  organisationID: ID
  user: RawUser
}

const endpointFor = (
  options: Resolved,
  method: Endpoint['method'],
  path: string,
  handler: (args: HandlerArgs) => Promise<Response>,
): Endpoint => ({
  handler: async (req) => {
    try {
      const tenant = await resolveAccountTenant(req, options)

      return await handler({ options, req, tenant })
    } catch (cause) {
      if (cause instanceof AccountAuthError) {
        return accountResponse({ error: { code: cause.code, message: cause.message } }, cause.status, cause.headers)
      }
      if (cause instanceof MergeError) {
        return accountResponse({ error: { code: cause.code, message: cause.message } }, cause.status)
      }
      // A view-as guard rail (assertNotViewingAs) refused the action.
      if (cause instanceof Forbidden) {
        return accountResponse(
          { error: { code: ERRORS.viewAsBlocked.code, message: ERRORS.viewAsBlocked.message } },
          ERRORS.viewAsBlocked.status,
        )
      }

      req.payload.logger.error({ err: cause, msg: `employer-signup: ${path} failed` })

      return accountResponse({ error: { code: 'server_error', message: 'Something went wrong.' } }, 500)
    }
  },
  method,
  path,
})

/** A signed-in employer who owns their organisation. Anyone else gets the same refusals. */
const ownerEndpoint = (
  options: Resolved,
  method: Endpoint['method'],
  path: string,
  action: string,
  handler: (args: OwnerHandlerArgs) => Promise<Response>,
): Endpoint =>
  endpointFor(options, method, path, async ({ req, tenant }) => {
    const user = await resolveAccountUser(req, tenant, options)
    if (!user) throw new AccountAuthError(ERRORS.notAuthenticated)

    await assertNotViewingAs(req, `organisation.${action}`)
    await enforceRateLimit({ action: `org-${action}`, identifier: String(user.id), options, req, tenant })

    const organisationID = getUserOrganisationID(user)
    const owner =
      getTenantRole(user, tenant.id) === 'employer' &&
      organisationID !== null &&
      (user as { organisationRole?: null | string }).organisationRole === 'owner'
    if (!owner) throw error('forbidden', 'Only the organisation owner can do this.', 403)

    return handler({ options, organisationID, req, tenant, user })
  })

const requireMembersAllowed = (tenant: AccountTenant): void => {
  if (!settingsOf(tenant).allowMembers) {
    throw error('members_disabled', 'This site does not allow inviting colleagues.', 403)
  }
}

// ---------------------------------------------------------------------------------------------
// Sign-up

/** The organisation (earliest first) whose normalised name matches, if any. */
export const findDuplicateOrganisation = async ({
  name,
  payload,
  req,
  slugs,
  tenantID,
}: {
  name: string
  payload: Payload
  req?: PayloadRequest
  slugs: PayloadJobsCollectionSlugs
  tenantID: ID
}): Promise<null | { id: ID; name: string }> => {
  const key = normaliseOrganisationName(name)
  if (key === '') return null

  // Names are compared in code: the key is not stored. One tenant has hundreds of organisations,
  // so a page at a time of ids and names is cheap.
  for (let page = 1; page < 200; page++) {
    const result = await payload.find({
      collection: slugs.organisations as CollectionSlug,
      depth: 0,
      limit: 500,
      overrideAccess: true,
      page,
      ...(req ? { req } : {}),
      select: { mergedInto: true, name: true },
      sort: 'createdAt',
      where: { tenant: { equals: tenantID } },
    })

    for (const doc of result.docs as unknown as { id: ID; mergedInto?: unknown; name?: string }[]) {
      if (idOf(doc.mergedInto) !== null) continue
      if (normaliseOrganisationName(doc.name) === key) return { id: doc.id, name: doc.name ?? '' }
    }

    if (!result.hasNextPage) return null
  }

  return null
}

const uniqueSlug = async (
  payload: Payload,
  req: PayloadRequest,
  slugs: PayloadJobsCollectionSlugs,
  tenantID: ID,
  name: string,
): Promise<string> => {
  const base = organisationSlugOf(name)

  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = attempt === 0 ? base : `${base}-${attempt === 1 ? '2' : randomHex(2)}`
    const { totalDocs } = await payload.count({
      collection: slugs.organisations as CollectionSlug,
      overrideAccess: true,
      req,
      where: { and: [{ tenant: { equals: tenantID } }, { slug: { equals: candidate } }] },
    })
    if (totalDocs === 0) return candidate
  }

  return `${base}-${randomHex(4)}`
}

/** The one answer a sign-up gets, whatever happened, so it cannot be used to probe addresses. */
const answer = (): Response =>
  accountResponse(
    {
      expiresInMinutes: SIGN_IN_CODE_TTL_SECONDS / 60,
      ok: true,
      resendAfterSeconds: SIGN_IN_RESEND_SECONDS,
    },
    202,
  )

const signUp = async ({ options, req, tenant }: HandlerArgs): Promise<Response> => {
  const body = await readBody(req)
  const settings = settingsOf(tenant)

  // The bot trap: a person never fills it in. Answer exactly as a real sign-up would.
  const trap = body[FORM_HONEYPOT_FIELD]
  if (typeof trap === 'string' ? trap.trim() !== '' : trap !== undefined && trap !== null && trap !== false) {
    return answer()
  }

  const email = normaliseEmail(body.email)
  const organisationName = text(body.organisationName, 200)
  const asked = body.kind === undefined || body.kind === null || body.kind === '' ? settings.defaultKind : body.kind
  const kind: OrganisationKind | undefined = ORGANISATION_KINDS.find((entry) => entry === asked)

  if (!email || !organisationName || !kind) {
    throw new AccountAuthError(ERRORS.invalidBody)
  }

  await checkTurnstile(options, body, requestIP(req.headers))
  await enforceRateLimit({ action: 'employer-signup', identifier: email, options, req, tenant })

  if (settings.blockDisposableEmails && isDisposableEmail(email, settings.extraDisposableDomains)) {
    throw error('disposable_email', 'Use a work or personal email address, not a temporary one.', 400)
  }

  if (!tenantSiteURL(tenant)) throw new AccountAuthError(ERRORS.tenantNotConfigured)

  const returnTo = safeReturnPath(body.returnTo)
  const keepSignedIn = body.keepSignedIn === true

  // An address that already has an account gets its sign-in code instead (a no-op when it cannot
  // sign in here). The reply is the same, so the form cannot be used to find out who is registered.
  if (await findUserByEmail(req.payload, options, email)) {
    await issueSignInCode({ email, keepSignedIn, options, req, returnTo, tenant })

    return answer()
  }

  const firstName = text(body.firstName, 100) || undefined
  const lastName = text(body.lastName, 100) || undefined
  const duplicate =
    settings.duplicateHandling === 'off'
      ? null
      : await findDuplicateOrganisation({
          name: organisationName,
          payload: req.payload,
          slugs: options.slugs,
          tenantID: tenant.id,
        })

  // The organisation and its owner are made together or not at all. A local request, not the
  // REST one: this is the system acting for a visitor with no account yet, and the tenant plugin
  // only lets such a request assign a tenant.
  const system = await createPayloadRequest({ payload: req.payload })
  const started = await initTransaction(system)
  let created: { organisation: { id: ID; name: string; slug: string }; user: RawUser }

  try {
    const organisation = (await req.payload.create({
      collection: options.slugs.organisations as CollectionSlug,
      data: {
        name: organisationName,
        possibleDuplicate: duplicate !== null,
        slug: await uniqueSlug(req.payload, system, options.slugs, tenant.id, organisationName),
        tenant: tenant.id,
        type: kind,
      } as never,
      overrideAccess: true,
      req: system,
    })) as unknown as { id: ID; name: string; slug: string }

    const user = (await req.payload.create({
      collection: options.usersSlug as CollectionSlug,
      context: { [ACCOUNT_SIGNUP_CONTEXT]: true },
      data: {
        email,
        firstName,
        lastName,
        organisation: organisation.id,
        organisationRole: 'owner',
        // Nobody signs in with this: the emailed code does it, and the person can set a password
        // later with "forgot password".
        password: randomHex(24),
        role: 'user',
        tenants: [{ role: 'employer', tenant: tenant.id }],
      } as never,
      disableVerificationEmail: true,
      overrideAccess: true,
      req: system,
    })) as unknown as RawUser

    await audit(system, {
      action: 'organisation.signup',
      actorID: user.id,
      detail: { duplicateOf: duplicate?.id ?? null, kind, organisation: organisation.id },
      targetID: organisation.id,
      tenantID: tenant.id,
    })

    if (started) await commitTransaction(system)
    created = { organisation, user }
  } catch (cause) {
    if (started) await killTransaction(system)

    // Someone signed up with this address a moment ago: treat it as the existing-account case.
    if (await findUserByEmail(req.payload, options, email)) {
      await issueSignInCode({ email, keepSignedIn, options, req, returnTo, tenant })

      return answer()
    }

    throw cause
  }

  // The rest is email. None of it can undo or block the sign-up.
  if (duplicate && settings.duplicateHandling === 'flag-and-ask') {
    await askExistingOwner({
      duplicate,
      options,
      req,
      requester: { email, name: [firstName, lastName].filter(Boolean).join(' ') || email },
      requesterOrganisation: created.organisation,
      requesterUser: created.user,
      settings,
      tenant,
    })
  }
  if (duplicate) {
    const adminEmail = (tenant as { adminEmail?: null | string }).adminEmail
    await notify(options, req, tenant, DUPLICATE_EVENT, {
      matchedName: duplicate.name,
      organisationName,
      requesterEmail: email,
    }, adminEmail ? adminEmail : null)
  }

  await issueSignInCode({ email, keepSignedIn, options, req, returnTo, tenant })

  return answer()
}

/** Join-request emails one owner gets in a day, however many sign-ups name their organisation. */
export const OWNER_ASKS_PER_DAY = 3

const mayAskOwner = async (req: PayloadRequest, tenant: AccountTenant, ownerEmail: string): Promise<boolean> => {
  const key = `mc:org-ask:${await sha256Hex(`${tenant.id}:${ownerEmail.toLowerCase()}`)}`
  const atomic = atomicKV(req.payload)

  if (atomic) return (await atomic.countInWindow(key, DAY_MS, Date.now())) <= OWNER_ASKS_PER_DAY

  // Without the Postgres pool: one-at-a-time read and write on the kv store.
  const now = Date.now()
  const current = await req.payload.kv.get<{ count: number; windowEnd: number }>(key)
  const live = current && current.windowEnd > now ? current : { count: 0, windowEnd: now + DAY_MS }
  await req.payload.kv.set(key, { count: live.count + 1, windowEnd: live.windowEnd })

  return live.count + 1 <= OWNER_ASKS_PER_DAY
}

/** The existing organisation's owner gets one email with approve and deny links. */
const askExistingOwner = async ({
  duplicate,
  options,
  req,
  requester,
  requesterOrganisation,
  requesterUser,
  settings,
  tenant,
}: {
  duplicate: { id: ID; name: string }
  options: Resolved
  req: PayloadRequest
  requester: { email: string; name: string }
  requesterOrganisation: { id: ID; name: string }
  requesterUser: RawUser
  settings: EmployerSignupSettings
  tenant: AccountTenant
}): Promise<void> => {
  const owners = await req.payload.find({
    collection: options.usersSlug as CollectionSlug,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    req,
    sort: 'createdAt',
    where: { and: [{ organisation: { equals: duplicate.id } }, { organisationRole: { equals: 'owner' } }] },
  })
  const owner = owners.docs[0] as unknown as (RawUser & { email: string }) | undefined
  const base = tenantSiteURL(tenant)
  // An organisation with no owner has nobody to ask: the flag is for the site manager.
  if (!owner || !base) return

  // PJ-144: sign-ups are open, so anyone could name an organisation and make this email go to its
  // owner again and again. Each owner is asked at most a few times a day; the site manager still
  // sees the flag on the sign-up either way.
  if (!(await mayAskOwner(req, tenant, owner.email))) return

  const { record, token } = await createRecord(req.payload, {
    email: owner.email,
    expiresAt: Date.now() + settings.joinRequestDays * DAY_MS,
    kind: 'join-request',
    organisationID: duplicate.id,
    requesterOrganisationID: requesterOrganisation.id,
    requesterUserID: requesterUser.id,
    tenantID: tenant.id,
  })

  const link = (decision: 'approve' | 'deny') =>
    `${base}${options.joinRequestPath}?${new URLSearchParams({ decision, token }).toString()}`

  const sent = await notify(options, req, tenant, JOIN_REQUEST_EVENT, {
    approveLink: link('approve'),
    denyLink: link('deny'),
    expiresAt: new Date(record.expiresAt).toISOString().slice(0, 10),
    firstName: owner.firstName ?? '',
    organisationName: duplicate.name,
    requesterEmail: requester.email,
    requesterName: requester.name,
    requesterOrganisationName: requesterOrganisation.name,
  }, owner.email)

  // An email that never left cannot be answered: do not keep a live token for it.
  if (!sent) await dropRecord(req.payload, record)
}

// ---------------------------------------------------------------------------------------------
// Join requests

const respondToJoinRequest = async ({ options, req, tenant }: HandlerArgs): Promise<Response> => {
  const body = await readBody(req)
  const decision = body.decision

  if (decision !== 'approve' && decision !== 'deny') throw new AccountAuthError(ERRORS.invalidBody)

  await enforceRateLimit({ action: 'org-join-request', options, req, tenant })

  const record = await peekRecord(req.payload, body.token, 'join-request', tenant.id)
  if (!record) throw new AccountAuthError(ERRORS.invalidToken)
  if (!(await spendRecord(req.payload, record))) throw new AccountAuthError(ERRORS.invalidToken)

  const actorID = (record.requesterUserID ?? record.organisationID) as ID

  if (decision === 'deny') {
    // The flag stays: a site manager can still merge or clear it.
    await audit(req, {
      action: 'organisation.join-request.deny',
      actorID,
      detail: { organisation: record.organisationID, requesterOrganisation: record.requesterOrganisationID },
      targetID: record.organisationID,
      tenantID: tenant.id,
    })

    return accountResponse({ decision, ok: true })
  }

  const owner = await findOwnerOf(req.payload, options, record.organisationID)

  try {
    const result = await mergeOrganisations({
      actorID: owner?.id ?? actorID,
      payload: req.payload,
      slugs: options.slugs,
      sourceID: record.requesterOrganisationID as ID,
      targetID: record.organisationID,
      usersSlug: options.usersSlug,
      via: 'join-request',
    })

    return accountResponse({ decision, merged: { jobs: result.jobs, members: result.members }, ok: true })
  } catch (cause) {
    // Not merged (an organisation was merged or removed meanwhile): give the request back so the
    // owner can try again or the site manager can merge it by hand.
    await req.payload.kv.set(recordKey(record), record)
    await req.payload.kv.set(await tokenKey(String(body.token)), { key: recordKey(record) })

    if (cause instanceof MergeError && cause.status < 500) {
      throw error('request_unavailable', 'This request can no longer be approved. A site manager can merge the organisations.', 409)
    }

    throw cause
  }
}

const findOwnerOf = async (
  payload: Payload,
  options: Resolved,
  organisationID: ID,
): Promise<null | { id: ID }> => {
  const { docs } = await payload.find({
    collection: options.usersSlug as CollectionSlug,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    sort: 'createdAt',
    where: { and: [{ organisation: { equals: organisationID } }, { organisationRole: { equals: 'owner' } }] },
  })

  return (docs[0] as unknown as { id: ID } | undefined) ?? null
}

// ---------------------------------------------------------------------------------------------
// Invites

const createInvite = async ({ options, organisationID, req, tenant, user }: OwnerHandlerArgs): Promise<Response> => {
  requireMembersAllowed(tenant)

  const body = await readBody(req)
  const email = normaliseEmail(body.email)
  if (!email) throw new AccountAuthError(ERRORS.invalidBody)

  const settings = settingsOf(tenant)
  if (settings.blockDisposableEmails && isDisposableEmail(email, settings.extraDisposableDomains)) {
    throw error('disposable_email', 'Use a work or personal email address, not a temporary one.', 400)
  }

  const base = tenantSiteURL(tenant)
  if (!base) throw new AccountAuthError(ERRORS.tenantNotConfigured)

  const existing = await findUserByEmail(req.payload, options, email)
  if (existing && sameID(getUserOrganisationID(existing), organisationID)) {
    throw error('already_member', 'This person is already in your organisation.', 409)
  }

  const open = await openInvites(req.payload, tenant.id, organisationID)
  const sameAddress = open.filter((invite) => invite.email === email)
  // A second invite to the same address replaces the first, so only the newest link works.
  for (const invite of sameAddress) await dropRecord(req.payload, invite)
  if (open.length - sameAddress.length >= MAX_OPEN_INVITES) {
    throw error('too_many_invites', 'Revoke an open invite before sending another.', 429)
  }

  const useCredits = typeof body.useCredits === 'boolean' ? body.useCredits : true
  const canBuy = typeof body.canBuy === 'boolean' ? body.canBuy : false

  const { record, token } = await createRecord(req.payload, {
    email,
    expiresAt: Date.now() + settings.inviteDays * DAY_MS,
    invitedBy: user.id,
    kind: 'invite',
    organisationID,
    permissions: { canBuy, useCredits },
    tenantID: tenant.id,
  })

  const organisation = (await req.payload.findByID({
    collection: options.slugs.organisations as CollectionSlug,
    depth: 0,
    id: organisationID,
    overrideAccess: true,
    req,
    select: { name: true },
  })) as unknown as { name?: string }

  const emailSent = await notify(options, req, tenant, INVITE_EVENT, {
    expiresAt: new Date(record.expiresAt).toISOString().slice(0, 10),
    inviteLink: `${base}${options.invitePath}?${new URLSearchParams({ token }).toString()}`,
    inviterName: fullName(user) || 'A colleague',
    organisationName: organisation?.name ?? '',
    siteName: tenant.name ?? tenant.slug,
  }, email)

  await audit(req, {
    action: 'organisation.invite',
    actorID: user.id,
    detail: { canBuy, invite: record.id, useCredits },
    targetID: organisationID,
    tenantID: tenant.id,
  })

  return accountResponse({ emailSent, invite: publicInvite(record) }, 201)
}

const listInvites = async ({ organisationID, req, tenant }: OwnerHandlerArgs): Promise<Response> =>
  accountResponse({
    invites: (await openInvites(req.payload, tenant.id, organisationID)).map(publicInvite),
  })

const inviteIDParam = (req: PayloadRequest): string => {
  const id = req.routeParams?.id
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) throw new AccountAuthError(ERRORS.invalidBody)

  return id
}

const revokeInvite = async ({ organisationID, req, tenant, user }: OwnerHandlerArgs): Promise<Response> => {
  const id = inviteIDParam(req)
  const invite = (await openInvites(req.payload, tenant.id, organisationID)).find((entry) => entry.id === id)
  if (!invite) throw error('not_found', 'That invite does not exist.', 404)

  await dropRecord(req.payload, invite)
  await audit(req, {
    action: 'organisation.invite.revoke',
    actorID: user.id,
    detail: { invite: id },
    targetID: organisationID,
    tenantID: tenant.id,
  })

  return accountResponse({ ok: true })
}

const acceptInvite = async ({ options, req, tenant }: HandlerArgs): Promise<Response> => {
  const body = await readBody(req)
  await enforceRateLimit({ action: 'org-invite-accept', options, req, tenant })

  const record = await peekRecord(req.payload, body.token, 'invite', tenant.id)
  if (!record) throw new AccountAuthError(ERRORS.invalidToken)

  // An invite sent before the site turned member invites off is refused too. It is not spent, so
  // it works again if the site turns them back on.
  requireMembersAllowed(tenant)

  const email = record.email
  const organisation = (await req.payload
    .findByID({
      collection: options.slugs.organisations as CollectionSlug,
      depth: 0,
      disableErrors: true,
      id: record.organisationID,
      overrideAccess: true,
      req,
    })
    .catch(() => null)) as null | { id: ID; mergedInto?: unknown; tenant?: unknown }
  // The organisation was removed or merged away since the invite: the link is dead.
  if (!organisation || idOf(organisation.mergedInto) !== null || !sameID(idOf(organisation.tenant), tenant.id)) {
    await dropRecord(req.payload, record)
    throw new AccountAuthError(ERRORS.invalidToken)
  }

  const existing = await findUserByEmail(req.payload, options, email)
  if (existing) {
    const inThisOrganisation = sameID(getUserOrganisationID(existing), record.organisationID)
    const employerHere = getTenantRole(existing, tenant.id) === 'employer'

    // No user belongs to several organisations, and an invite never changes a seeker's or staff
    // member's role or adds a second site to an account.
    if (!inThisOrganisation && (!employerHere || getUserOrganisationID(existing) !== null)) {
      throw error('account_unavailable', 'This address already has an account that cannot join this organisation.', 409)
    }
  }

  const rawPassword = body.password
  if (!existing && rawPassword !== undefined && rawPassword !== null) {
    if (typeof rawPassword !== 'string' || rawPassword.length < 8 || rawPassword.length > 128) {
      throw new AccountAuthError(ERRORS.weakPassword)
    }
  }

  // Spent before anything is written, and only one request gets it.
  if (!(await spendRecord(req.payload, record))) throw new AccountAuthError(ERRORS.invalidToken)

  const started = await initTransaction(req)
  let user: RawUser

  try {
    if (existing) {
      user = (await req.payload.update({
        collection: options.usersSlug as CollectionSlug,
        data: {
          canBuy: record.permissions?.canBuy ?? false,
          organisation: record.organisationID,
          organisationRole: 'member',
          useCredits: record.permissions?.useCredits ?? true,
        } as never,
        id: existing.id,
        overrideAccess: true,
        req,
      })) as unknown as RawUser
    } else {
      user = (await req.payload.create({
        collection: options.usersSlug as CollectionSlug,
        context: { [ACCOUNT_SIGNUP_CONTEXT]: true },
        data: {
          canBuy: record.permissions?.canBuy ?? false,
          email,
          firstName: text(body.firstName, 100) || undefined,
          lastName: text(body.lastName, 100) || undefined,
          organisation: record.organisationID,
          organisationRole: 'member',
          password: typeof rawPassword === 'string' ? rawPassword : randomHex(24),
          role: 'user',
          tenants: [{ role: 'employer', tenant: tenant.id }],
          useCredits: record.permissions?.useCredits ?? true,
        } as never,
        disableVerificationEmail: true,
        overrideAccess: true,
        req,
      })) as unknown as RawUser
    }

    await audit(req, {
      action: 'organisation.invite.accept',
      actorID: user.id,
      detail: { invite: record.id },
      targetID: record.organisationID,
      tenantID: tenant.id,
    })

    if (started) await commitTransaction(req)
  } catch (cause) {
    if (started) await killTransaction(req)
    // Give the invite back: the person did not join.
    await req.payload.kv.set(recordKey(record), record)
    await req.payload.kv.set(`${TOKEN_PREFIX}${record.tokenHash}`, { key: recordKey(record) })

    throw cause
  }

  const fresh = (await findUserByEmail(req.payload, options, email)) as RawUser
  // Holding the emailed token proves the address, as the sign-in code does. Done after the commit,
  // in one statement, so the welcome goes only to the request that confirmed it.
  if (await confirmUserAddress(req.payload, options.usersSlug, fresh.id)) {
    // PJ-144: a password set before the address was proven is not the owner's to trust.
    if (existing) {
      await req.payload.update({
        id: fresh.id,
        collection: options.usersSlug as CollectionSlug,
        data: { password: randomHex(24) } as never,
        overrideAccess: true,
        req,
      })
    }
    await sendWelcomeEmail(req.payload, options, tenant, fresh)
  }

  const session = await issueSession({
    keepSignedIn: false,
    payload: req.payload,
    seconds: sessionSeconds(tenant as never, false),
    userID: fresh.id,
    usersSlug: options.usersSlug,
  })

  return accountResponse({
    exp: session.exp,
    expiresIn: session.expiresIn,
    organisation: record.organisationID,
    token: session.token,
    user: publicUser(fresh, tenant.id),
  })
}

// ---------------------------------------------------------------------------------------------
// Members

type MemberDoc = RawUser & { canBuy?: boolean; organisationRole?: null | string; useCredits?: boolean }

const publicMember = (member: MemberDoc) => ({
  canBuy: member.canBuy === true,
  email: member.email,
  firstName: member.firstName ?? null,
  id: member.id,
  lastName: member.lastName ?? null,
  role: member.organisationRole === 'owner' ? 'owner' : 'member',
  useCredits: member.useCredits !== false,
})

const listMembers = async ({ options, organisationID, req, tenant }: OwnerHandlerArgs): Promise<Response> => {
  const { docs } = await req.payload.find({
    collection: options.usersSlug as CollectionSlug,
    depth: 0,
    limit: 200,
    overrideAccess: true,
    sort: 'createdAt',
    where: { and: [{ organisation: { equals: organisationID } }, { 'tenants.tenant': { equals: tenant.id } }] },
  })

  return accountResponse({ members: (docs as unknown as MemberDoc[]).map(publicMember) })
}

/** The member `:id` of the owner's own organisation: never the owner, never anyone else's. */
const memberOf = async ({
  options,
  organisationID,
  req,
  tenant,
  user,
}: OwnerHandlerArgs): Promise<MemberDoc> => {
  const id = req.routeParams?.id
  if (typeof id !== 'string' && typeof id !== 'number') throw new AccountAuthError(ERRORS.invalidBody)

  const member = (await req.payload
    .findByID({
      collection: options.usersSlug as CollectionSlug,
      depth: 0,
      disableErrors: true,
      id,
      overrideAccess: true,
      req,
    })
    .catch(() => null)) as MemberDoc | null

  if (
    !member ||
    !sameID(getUserOrganisationID(member as MissionControlUser), organisationID) ||
    getTenantRole(member as MissionControlUser, tenant.id) !== 'employer'
  ) {
    throw error('not_found', 'That member does not exist.', 404)
  }
  if (sameID(member.id, user.id) || member.organisationRole === 'owner') {
    throw error('forbidden', 'The owner cannot be changed here.', 403)
  }

  return member
}

const removeMember = async (args: OwnerHandlerArgs): Promise<Response> => {
  const member = await memberOf(args)
  const { options, organisationID, req, tenant, user } = args
  // The system acts here, after the owner check above: the users' own rule for who may link an
  // account to an organisation is for staff.
  const system = await createPayloadRequest({ payload: req.payload })

  await req.payload.update({
    collection: options.usersSlug as CollectionSlug,
    data: { canBuy: false, organisation: null, organisationRole: null, useCredits: true } as never,
    id: member.id,
    overrideAccess: true,
    req: system,
  })

  await audit(system, {
    action: 'organisation.member.remove',
    actorID: user.id,
    targetID: member.id,
    detail: { organisation: organisationID },
    tenantID: tenant.id,
  })

  return accountResponse({ ok: true })
}

const setPermissions = async (args: OwnerHandlerArgs): Promise<Response> => {
  const member = await memberOf(args)
  const { options, organisationID, req, tenant, user } = args
  const body = await readBody(req)

  const changes: { canBuy?: boolean; useCredits?: boolean } = {}
  if (typeof body.canBuy === 'boolean') changes.canBuy = body.canBuy
  if (typeof body.useCredits === 'boolean') changes.useCredits = body.useCredits
  if (Object.keys(changes).length === 0) throw new AccountAuthError(ERRORS.invalidBody)

  const system = await createPayloadRequest({ payload: req.payload })
  const updated = (await req.payload.update({
    collection: options.usersSlug as CollectionSlug,
    data: changes as never,
    id: member.id,
    overrideAccess: true,
    req: system,
  })) as unknown as MemberDoc

  await audit(system, {
    action: 'organisation.member.permissions',
    actorID: user.id,
    detail: { ...changes, organisation: organisationID },
    targetID: member.id,
    tenantID: tenant.id,
  })

  return accountResponse({ member: publicMember({ ...member, ...updated, ...changes }) })
}

// ---------------------------------------------------------------------------------------------

/** The employer sign-up, invite, join-request and member endpoints, for the tenants collection. */
export const employerSignupEndpoints = (incoming: EmployerSignupOptions = {}): Endpoint[] => {
  const options = resolveSignupOptions(incoming)

  return [
    endpointFor(options, 'post', EMPLOYER_SIGNUP_PATH, signUp),
    endpointFor(options, 'post', `${ORGANISATION_PATH}/join-requests/respond`, respondToJoinRequest),
    endpointFor(options, 'post', `${ORGANISATION_PATH}/invites/accept`, acceptInvite),
    ownerEndpoint(options, 'get', `${ORGANISATION_PATH}/members`, 'members', listMembers),
    ownerEndpoint(options, 'post', `${ORGANISATION_PATH}/members/:id/remove`, 'member-remove', removeMember),
    ownerEndpoint(
      options,
      'post',
      `${ORGANISATION_PATH}/members/:id/permissions`,
      'member-permissions',
      setPermissions,
    ),
    ownerEndpoint(options, 'get', `${ORGANISATION_PATH}/invites`, 'invites', listInvites),
    ownerEndpoint(options, 'post', `${ORGANISATION_PATH}/invites`, 'invite', createInvite),
    ownerEndpoint(options, 'post', `${ORGANISATION_PATH}/invites/:id/revoke`, 'invite-revoke', revokeInvite),
  ]
}
