import {
  Forbidden,
  logoutOperation,
  type CollectionBeforeChangeHook,
  type CollectionBeforeOperationHook,
  type CollectionSlug,
  type Endpoint,
  type Payload,
  type PayloadRequest,
} from 'payload'

import { getTenantRole, type MissionControlUser, type TenantRole } from './access'
import { createTenantEmailSender, type TenantEmailSender } from './email'
import {
  isVerificationTokenExpired,
  spendVerificationToken,
  VERIFICATION_RESEND_INTERVAL_MS,
  verificationIssuedAt,
} from './account-verified'
import { isDisposableEmail } from './employer-signup-rules'
import { readEmployerSignupSettings } from './employer-signup-settings'
import type { FormTurnstileOptions } from './forms'
import {
  dropSession,
  issueSession,
  renewRollingSession,
  sessionIDOf,
  sessionSeconds,
} from './account-sessions'
import { createMemoryRateLimiter, type RateLimiter } from './rate-limit'
import type { SignInEmailSender } from './sign-in'
import { resolveSiteKey } from './site-keys'
import { assertNotViewingAs, exitViewAs, getViewAs, redeemViewAsCode } from './view-as'

/**
 * Front-end account auth (PJ-81). The Astro sites call these endpoints server-side with their
 * site key (`x-site-key`, PJ-07). The site keeps the returned token in an httpOnly cookie on
 * its own domain; see docs/ACCOUNT-AUTH.md for the cookie contract.
 *
 * Everything is scoped to one tenant: `/api/tenants/:slug/account/*`. The tenant in the path
 * must be the tenant the site key belongs to, and a user can only sign in on a tenant they are
 * a member of. Login goes through Payload's own login operation, so `beforeLogin` hooks (the
 * WordPress legacy hash login, PJ-34) and lockout apply as they do everywhere else.
 *
 * PJ-29 (employer sign-up) reuses `resolveAccountTenant`, `registerAccountUser`,
 * `enforceRateLimit` and `accountResponse` rather than copying them.
 */

/**
 * Path under the tenants collection. Payload routes `/api/tenants/*` to the collection's own
 * endpoints, so these are collection endpoints and the full URL is
 * `/api/tenants/:slug/account/<action>`. PJ-29 adds `/:slug/employer-signup` the same way.
 */
export const ACCOUNT_AUTH_BASE_PATH = '/:slug/account'

/** Context flag set while creating a site account, so the first-user bootstrap hook skips it. */
export const ACCOUNT_SIGNUP_CONTEXT = 'missionControlAccountSignup'

/** Header an authenticated site uses to pass the real visitor IP for rate limiting. */
export const END_USER_IP_HEADER = 'x-end-user-ip'

export const PASSWORD_MIN_LENGTH = 8
// Payload hashes with PBKDF2; cap the input so a huge body cannot be used to burn CPU.
export const PASSWORD_MAX_LENGTH = 128

/**
 * Users collection hooks that make `auth.verify` apply to site sign-ups only.
 *
 * - Payload never sends its own verification email. Site sign-ups send a tenant-branded one
 *   from `registerAccountUser`, and the default email would link to the admin panel.
 * - Users created any other way (the admin, scripts, imports) are verified on creation, as
 *   they were before verification was switched on.
 */
export const accountUserHooks: {
  beforeChange: CollectionBeforeChangeHook
  beforeOperation: CollectionBeforeOperationHook
} = {
  beforeChange: ({ data, operation, req }) => {
    if (operation === 'create' && !req.context?.[ACCOUNT_SIGNUP_CONTEXT]) {
      data._verified = true
    }

    return data
  },
  beforeOperation: ({ args, operation }) =>
    operation === 'create' ? { ...args, disableVerificationEmail: true } : args,
}

export type AccountTenant = TenantEmailSender & {
  domains?: null | { domain?: null | string }[]
  id: number | string
  name?: null | string
  slug: string
}

export type AccountAuthOptions = {
  /** Tenant roles that may sign in on a site. Other members use the admin. */
  accountRoles?: readonly TenantRole[]
  /**
   * Rate limiter, or a function returning one per request. Pass the Cloudflare Rate Limiting
   * binding in production (it matches this shape). Defaults to an in-memory limiter per isolate.
   */
  rateLimiter?: ((req: PayloadRequest) => RateLimiter | undefined) | RateLimiter
  /** Path on the tenant site that receives the reset link. */
  resetPasswordPath?: string
  /**
   * Sends a sign-in email through the tenant's email templates: `sendEmail(event, doc)`, the same
   * shape as `sendTemplate` (PJ-50). Without it the code email is a plain inline message.
   */
  sendEmail?: SignInEmailSender
  /** Path on the tenant site that receives the sign-in link. */
  signInPath?: string
  /** The site's sign-in page, linked from the welcome email. It needs no token. */
  signInPagePath?: string
  /** Turnstile on the request-code and register endpoints. Fails closed without a secret. */
  turnstile?: FormTurnstileOptions
  tenantsSlug?: string
  usersSlug?: string
  /** Path on the tenant site that receives the verification link. */
  verifyEmailPath?: string
}

export type ResolvedOptions = Required<
  Omit<AccountAuthOptions, 'rateLimiter' | 'sendEmail' | 'turnstile'>
> & {
  rateLimiter: AccountAuthOptions['rateLimiter']
  sendEmail: AccountAuthOptions['sendEmail']
  turnstile: AccountAuthOptions['turnstile']
}

type ApiError = { code: string; message: string; status: number }

export const ERRORS = {
  invalidBody: { code: 'invalid_request', message: 'The request body is not valid.', status: 400 },
  disposableEmail: {
    code: 'disposable_email',
    message: 'Use a work or personal email address, not a temporary one.',
    status: 400,
  },
  invalidCredentials: {
    code: 'invalid_credentials',
    message: 'The email or password is incorrect.',
    status: 401,
  },
  viewAsBlocked: {
    code: 'view_as_blocked',
    message: 'This is not available while viewing the site as a user.',
    status: 403,
  },
  invalidSiteKey: {
    code: 'invalid_site_key',
    message: 'A valid site key is required.',
    status: 401,
  },
  invalidToken: {
    code: 'invalid_token',
    message: 'This link is invalid or has expired.',
    status: 400,
  },
  tokenExpired: {
    code: 'token_expired',
    message: 'This verification link has expired. Request a new one.',
    status: 400,
  },
  notAuthenticated: { code: 'not_authenticated', message: 'Not signed in.', status: 401 },
  tenantMismatch: {
    code: 'tenant_mismatch',
    message: 'This site key does not belong to this tenant.',
    status: 403,
  },
  tenantNotConfigured: {
    code: 'tenant_not_configured',
    message: 'This tenant has no site domain to build links with.',
    status: 500,
  },
  tenantNotFound: { code: 'tenant_not_found', message: 'Unknown tenant.', status: 404 },
  tooManyRequests: {
    code: 'too_many_requests',
    message: 'Too many attempts. Try again in a minute.',
    status: 429,
  },
  unverified: {
    code: 'email_not_verified',
    message: 'Verify your email address before signing in.',
    status: 403,
  },
  weakPassword: {
    code: 'invalid_password',
    message: `Use a password of ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`,
    status: 400,
  },
} satisfies Record<string, ApiError>

/** A thrown API error, turned into a JSON response by the endpoint wrapper. */
export class AccountAuthError extends Error {
  readonly code: string
  readonly headers?: Record<string, string>
  readonly status: number

  constructor({ code, message, status }: ApiError, headers?: Record<string, string>) {
    super(message)
    this.name = 'AccountAuthError'
    this.code = code
    this.headers = headers
    this.status = status
  }
}

export const accountResponse = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response =>
  Response.json(body, {
    headers: { 'cache-control': 'no-store', ...headers },
    status,
  })

const errorResponse = (error: AccountAuthError): Response =>
  accountResponse(
    { error: { code: error.code, message: error.message } },
    error.status,
    error.headers,
  )

const DEFAULTS: ResolvedOptions = {
  accountRoles: ['seeker', 'employer'],
  rateLimiter: undefined,
  sendEmail: undefined,
  signInPath: '/account/sign-in/verify',
  signInPagePath: '/account/sign-in',
  turnstile: undefined,
  resetPasswordPath: '/account/reset-password',
  tenantsSlug: 'tenants',
  usersSlug: 'users',
  verifyEmailPath: '/account/verify-email',
}

export const resolveOptions = (options: AccountAuthOptions = {}): ResolvedOptions => ({
  ...DEFAULTS,
  ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)),
})

export type RawUser = MissionControlUser & {
  _verificationToken?: null | string
  /** When the current verification link was issued (PJ-149). */
  verificationSentAt?: Date | null | string
  email: string
  firstName?: null | string
  id: number | string
  lastName?: null | string
}

export const normaliseEmail = (value: unknown): null | string => {
  if (typeof value !== 'string') return null

  const email = value.trim().toLowerCase()

  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}

export const readBody = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    const body: unknown = await req.json?.()

    if (body && typeof body === 'object' && !Array.isArray(body)) {
      return body as Record<string, unknown>
    }
  } catch {
    // fall through to the error below
  }

  throw new AccountAuthError(ERRORS.invalidBody)
}

const readPassword = (body: Record<string, unknown>): string => {
  const { password } = body

  if (
    typeof password !== 'string' ||
    password.length < PASSWORD_MIN_LENGTH ||
    password.length > PASSWORD_MAX_LENGTH
  ) {
    throw new AccountAuthError(ERRORS.weakPassword)
  }

  return password
}

const readOptionalName = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : undefined

/**
 * Resolve the tenant for an account request. The site key must be present and valid, and it
 * must belong to the tenant named in the path. An aggregate key does not sign users in on
 * other tenants: accounts are always per tenant.
 */
export const resolveAccountTenant = async (
  req: PayloadRequest,
  options: Pick<ResolvedOptions, 'tenantsSlug'>,
): Promise<AccountTenant> => {
  const siteKey = await resolveSiteKey(req)
  if (!siteKey) throw new AccountAuthError(ERRORS.invalidSiteKey)

  const slug = req.routeParams?.slug
  if (typeof slug !== 'string' || !slug) throw new AccountAuthError(ERRORS.tenantNotFound)

  const result = await req.payload.find({
    collection: options.tenantsSlug as CollectionSlug,
    depth: 0,
    limit: 1,
    overrideAccess: true,
    pagination: false,
    where: { slug: { equals: slug } },
  })

  const tenant = result.docs[0] as unknown as AccountTenant | undefined
  if (!tenant) throw new AccountAuthError(ERRORS.tenantNotFound)

  if (String(tenant.id) !== String(siteKey.tenantID)) {
    throw new AccountAuthError(ERRORS.tenantMismatch)
  }

  return tenant
}

const memoryLimiter = createMemoryRateLimiter({ limit: 10, windowMs: 60_000 })

const limiterFor = (
  req: PayloadRequest,
  options: Pick<ResolvedOptions, 'rateLimiter'>,
): RateLimiter => {
  const configured =
    typeof options.rateLimiter === 'function' ? options.rateLimiter(req) : options.rateLimiter

  return configured ?? memoryLimiter
}

/**
 * The visitor's address. `x-end-user-ip` is the site's word for who its visitor is, so it counts
 * only after the site key has authenticated the caller. Without one (Payload's own routes, PJ-150)
 * anyone could rotate it per request, so only Cloudflare's header is used.
 */
const clientIP = (req: PayloadRequest, trustEndUserIP = true): string =>
  (trustEndUserIP ? req.headers.get(END_USER_IP_HEADER)?.trim() : undefined) ||
  req.headers.get('cf-connecting-ip')?.trim() ||
  'unknown'

/**
 * Rate limit an action per tenant and visitor IP, and per identifier (usually the email) so
 * rotating IPs does not get around the limit. Throws a 429 when any key is over its limit.
 */
export const enforceRateLimit = async ({
  action,
  identifier,
  options,
  req,
  tenant,
  trustEndUserIP = true,
}: {
  action: string
  identifier?: null | string
  options: Pick<ResolvedOptions, 'rateLimiter'>
  req: PayloadRequest
  tenant: Pick<AccountTenant, 'id'>
  /** False for callers with no site key: the visitor is then only who Cloudflare says it is. */
  trustEndUserIP?: boolean
}): Promise<void> => {
  const limiter = limiterFor(req, options)
  const prefix = `${action}:${tenant.id}`
  const keys = [`${prefix}:ip:${clientIP(req, trustEndUserIP)}`]

  if (identifier) keys.push(`${prefix}:id:${identifier}`)

  for (const key of keys) {
    const { success } = await limiter.limit({ key })

    if (!success) throw new AccountAuthError(ERRORS.tooManyRequests, { 'retry-after': '60' })
  }
}

export const canSignInOn = (
  user: MissionControlUser | null | undefined,
  tenantID: number | string,
  options: Pick<ResolvedOptions, 'accountRoles'>,
): boolean => {
  const role = getTenantRole(user, tenantID)

  return role !== null && options.accountRoles.includes(role)
}

export const findUserByEmail = async (
  payload: Payload,
  options: Pick<ResolvedOptions, 'usersSlug'>,
  email: string,
): Promise<RawUser | null> =>
  (await payload.db.findOne({
    collection: options.usersSlug as CollectionSlug,
    where: { email: { equals: email } },
  })) as unknown as RawUser | null

export const publicUser = (user: RawUser, tenantID: number | string) => ({
  id: user.id,
  email: user.email,
  firstName: user.firstName ?? null,
  lastName: user.lastName ?? null,
  role: getTenantRole(user, tenantID),
})

/** The site URL for links in emails. Uses the tenant's first domain, never request input. */
export const tenantSiteURL = (tenant: AccountTenant): null | string => {
  const raw = tenant.domains?.find((row) => row?.domain)?.domain?.trim()
  if (!raw) return null

  const host = raw.replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)

  return `${local ? 'http' : 'https'}://${host}`
}

const escapeHTML = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/**
 * Sends one of the account emails (PJ-126): `account-verify-email`, `account-password-reset` or
 * `account-welcome`, through the tenant's template, so the text, sender and branding are the
 * tenant's, the on/off switch and the non-production redirect apply, and the email log has a row.
 * A host that turned the email engine off gets the inline text instead.
 *
 * It never throws: the caller answers the same way whether or not the email went out, so an
 * address cannot be probed. A failure is logged without the address.
 */
const sendAccountEmail = async ({
  doc,
  event,
  fallback,
  payload,
  tenant,
  to,
}: {
  doc: Record<string, unknown>
  event: 'account-password-reset' | 'account-verify-email' | 'account-welcome'
  fallback: Parameters<typeof sendLinkEmail>[0] | null
  payload: Payload
  tenant: AccountTenant
  to: string
}): Promise<void> => {
  try {
    const engine = (payload.config.custom as { payloadJobs?: { email?: unknown } } | undefined)?.payloadJobs?.email

    if (!engine) {
      if (fallback) await sendLinkEmail(fallback)

      return
    }

    // Loaded here, not at the top: the email engine imports collections that import this file.
    const { sendTemplate } = await import('./email-engine/send')
    const result = await sendTemplate(
      payload,
      event,
      { ...doc, siteName: tenant.name ?? tenant.slug, to },
      { tenant: tenant.id, to },
    )

    if (result.status === 'failed') {
      payload.logger.error(`account-auth: could not send ${event}: ${result.error ?? 'unknown error'}`)
    }
  } catch (error) {
    payload.logger.error({ err: error, msg: `account-auth: could not send ${event}` })
  }
}

/**
 * The welcome email, sent once when an address is first confirmed. Callers pass only a user
 * whose `_verified` flag they just turned on. No password is ever in it.
 */
export const sendWelcomeEmail = (
  payload: Payload,
  options: AccountAuthOptions,
  tenant: AccountTenant,
  user: Pick<RawUser, 'email' | 'firstName'>,
): Promise<void> => {
  const resolved = resolveOptions(options)
  const base = tenantSiteURL(tenant)

  return sendAccountEmail({
    doc: { firstName: user.firstName ?? '', signInLink: base ? `${base}${resolved.signInPagePath}` : '' },
    event: 'account-welcome',
    fallback: null,
    payload,
    tenant,
    to: user.email,
  })
}

// Used only where the email engine is off (`payloadJobs({ email: false })`). With it on, the account
// emails are the tenant's templates (PJ-126) and these are not reached. Still in the tenant's layout.
const linkEmail = ({
  intro,
  label,
  tenant,
  url,
}: {
  intro: string
  label: string
  tenant: AccountTenant
  url: string
}): string => {
  const name = escapeHTML(tenant.name ?? tenant.slug)
  const href = escapeHTML(url)

  return (
    `<p>${escapeHTML(intro)}</p>` +
    `<p><a href="${href}">${escapeHTML(label)}</a></p>` +
    `<p>If the link does not work, copy this address into your browser:<br>${href}</p>` +
    `<p>${name}</p>`
  )
}

const sendLinkEmail = async ({
  payload,
  subject,
  tenant,
  to,
  ...content
}: {
  intro: string
  label: string
  payload: Payload
  subject: string
  tenant: AccountTenant
  to: string
  url: string
}): Promise<void> => {
  try {
    const { wrapInTenantLayout } = await import('./email-engine/send')

    await createTenantEmailSender(payload)({
      html: (await wrapInTenantLayout(payload, tenant.id, linkEmail({ ...content, tenant }))).html,
      subject,
      tenant,
      to,
    })
  } catch (error) {
    // The caller answers the same way whether or not the email went out, so an address
    // cannot be probed. Log it so the failure is visible.
    payload.logger.error({ err: error, msg: `account-auth: could not send "${subject}"` })
  }
}

const sendVerificationEmail = (
  payload: Payload,
  options: ResolvedOptions,
  tenant: AccountTenant,
  user: Pick<RawUser, 'email' | 'firstName'>,
  token: string,
): Promise<void> => {
  const base = tenantSiteURL(tenant)!
  const name = tenant.name ?? tenant.slug
  const url = `${base}${options.verifyEmailPath}?token=${encodeURIComponent(token)}`

  return sendAccountEmail({
    doc: { verifyLink: url },
    event: 'account-verify-email',
    fallback: {
      intro: `Confirm your email address to finish creating your ${name} account.`,
      label: 'Verify my email',
      payload,
      subject: `Verify your email for ${name}`,
      tenant,
      to: user.email,
      url,
    },
    payload,
    tenant,
    to: user.email,
  })
}

export type RegisterAccountUserArgs = {
  email: string
  firstName?: string
  lastName?: string
  options?: AccountAuthOptions
  password: string
  payload: Payload
  /** Tenant role for the new user: `seeker` here, `employer` for PJ-29. */
  role: TenantRole
  tenant: AccountTenant
}

/**
 * Create an unverified user who is a member of one tenant, and email the verification link
 * from the tenant's sender. Returns `null` without creating anything when the email is already
 * registered. An existing unverified member of this tenant gets the link again, which is how a
 * lost email is resent without a separate endpoint. PJ-29 calls this with `role: 'employer'`
 * and then creates the organisation.
 */
export const registerAccountUser = async ({
  email,
  firstName,
  lastName,
  options: incoming,
  password,
  payload,
  role,
  tenant,
}: RegisterAccountUserArgs): Promise<null | RawUser> => {
  const options = resolveOptions(incoming)

  if (!tenantSiteURL(tenant)) throw new AccountAuthError(ERRORS.tenantNotConfigured)

  const existing = await findUserByEmail(payload, options, email)

  if (existing) {
    if (isUnverifiedMemberOf(existing, tenant.id, role)) {
      await resendVerification(payload, options, tenant, existing)
    }

    return null
  }

  const created = (await payload.create({
    collection: options.usersSlug as CollectionSlug,
    context: { [ACCOUNT_SIGNUP_CONTEXT]: true },
    data: {
      email,
      firstName,
      lastName,
      password,
      role: 'user',
      tenants: [{ role, tenant: tenant.id }],
    } as never,
    disableVerificationEmail: true,
    overrideAccess: true,
  })) as unknown as RawUser

  // The create result hides the token, so read it from the database.
  const stored = (await payload.db.findOne({
    collection: options.usersSlug as CollectionSlug,
    where: { id: { equals: created.id } },
  })) as unknown as RawUser | null

  if (stored?._verificationToken) {
    // The link's clock starts when it is issued; the token Payload made is the one emailed.
    await payload.db.updateOne({
      id: created.id,
      collection: options.usersSlug as CollectionSlug,
      data: { verificationSentAt: new Date().toISOString() },
      returning: false,
    })
    await sendVerificationEmail(payload, options, tenant, created, stored._verificationToken)
  }

  return created
}

const isUnverifiedMemberOf = (user: RawUser, tenantID: number | string, role: TenantRole): boolean =>
  (user as { _verified?: boolean })._verified === false && getTenantRole(user, tenantID) === role

/**
 * Email a fresh verification link to an unverified member (PJ-149). A new random token replaces
 * the old one, so an earlier link stops working, and the seven days run from now. Asking again
 * within a minute of the last link sends nothing, so the form cannot flood an inbox.
 */
export const resendVerification = async (
  payload: Payload,
  options: ResolvedOptions,
  tenant: AccountTenant,
  user: RawUser,
  now: number = Date.now(),
): Promise<boolean> => {
  const issued = verificationIssuedAt(user)
  if (user._verificationToken && issued !== null && now - issued < VERIFICATION_RESEND_INTERVAL_MS) {
    return false
  }

  const token = Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')

  await payload.db.updateOne({
    id: user.id,
    collection: options.usersSlug as CollectionSlug,
    data: { _verificationToken: token, verificationSentAt: new Date(now).toISOString() },
    returning: false,
  })
  await sendVerificationEmail(payload, options, tenant, user, token)

  return true
}

const findByToken = async (
  payload: Payload,
  options: ResolvedOptions,
  field: '_verificationToken' | 'resetPasswordToken',
  token: unknown,
): Promise<RawUser | null> => {
  if (typeof token !== 'string' || !token || token.length > 200) return null

  return (await payload.db.findOne({
    collection: options.usersSlug as CollectionSlug,
    where: { [field]: { equals: token } },
  })) as unknown as RawUser | null
}

const statusOf = (error: unknown): number =>
  typeof (error as { status?: unknown })?.status === 'number'
    ? (error as { status: number }).status
    : 500

/** Map a Payload login failure to the API error the site sees. */
const mapLoginError = (error: unknown): AccountAuthError => {
  const name = (error as { name?: string })?.name

  if (name === 'AuthenticationError') return new AccountAuthError(ERRORS.invalidCredentials)
  if (name === 'UnverifiedEmail') return new AccountAuthError(ERRORS.unverified)
  if (name === 'LockedAuth') {
    return new AccountAuthError(ERRORS.tooManyRequests, { 'retry-after': '600' })
  }

  // Anything a `beforeLogin` hook throws on purpose (a 4xx) is passed on as a generic failure.
  return statusOf(error) < 500
    ? new AccountAuthError(ERRORS.invalidCredentials)
    : (error as AccountAuthError)
}

export type Handler = (args: {
  options: ResolvedOptions
  req: PayloadRequest
  tenant: AccountTenant
}) => Promise<Response>

export const endpoint = (
  options: ResolvedOptions,
  method: Endpoint['method'],
  path: string,
  handler: Handler,
): Endpoint => ({
  handler: async (req) => {
    try {
      const tenant = await resolveAccountTenant(req, options)

      return await handler({ options, req, tenant })
    } catch (error) {
      if (error instanceof AccountAuthError) return errorResponse(error)
      // A view-as guard rail (assertNotViewingAs) refused the action.
      if (error instanceof Forbidden) return errorResponse(new AccountAuthError(ERRORS.viewAsBlocked))

      req.payload.logger.error({ err: error, msg: `account-auth: ${path} failed` })

      return accountResponse(
        { error: { code: 'server_error', message: 'Something went wrong.' } },
        500,
      )
    }
  },
  method,
  path: `${ACCOUNT_AUTH_BASE_PATH}/${path}`,
})

export const SUBMITTED_OK = { ok: true }

const login: Handler = async ({ options, req, tenant }) => {
  const body = await readBody(req)
  const email = normaliseEmail(body.email)
  const { password } = body

  if (!email || typeof password !== 'string' || !password || password.length > 1000) {
    throw new AccountAuthError(ERRORS.invalidCredentials)
  }

  await enforceRateLimit({ action: 'login', identifier: email, options, req, tenant })

  // A user from another tenant gets the same answer as a wrong password, and Payload's login
  // never runs for them, so their password is not even checked on this tenant.
  const existing = await findUserByEmail(req.payload, options, email)
  if (existing && !canSignInOn(existing, tenant.id, options)) {
    throw new AccountAuthError(ERRORS.invalidCredentials)
  }

  let result
  try {
    result = await req.payload.login({
      collection: options.usersSlug as CollectionSlug,
      data: { email, password },
      overrideAccess: true,
    })
  } catch (error) {
    throw mapLoginError(error)
  }

  const user = result.user as unknown as RawUser

  // Belt and braces: the pre-check above already covers this.
  if (!result.token || !canSignInOn(user, tenant.id, options)) {
    throw new AccountAuthError(ERRORS.invalidCredentials)
  }

  // Payload's login session lasts the collection-wide token lifetime. Swap it for one of the
  // tenant's length, ticked or not (PJ-109).
  const keepSignedIn = body.keepSignedIn === true
  const loginSid = sessionIDOf(result.token)
  const session = await issueSession({
    keepSignedIn,
    payload: req.payload,
    seconds: sessionSeconds(tenant as never, keepSignedIn),
    userID: user.id,
    usersSlug: options.usersSlug,
  })
  if (loginSid) await dropSession({ payload: req.payload, sid: loginSid, userID: user.id, usersSlug: options.usersSlug })

  return accountResponse({
    exp: session.exp,
    expiresIn: session.expiresIn,
    keepSignedIn,
    token: session.token,
    user: publicUser(user, tenant.id),
  })
}

/**
 * The signed-in user, or null. Membership is re-read from the database here instead of trusting
 * `req.user` (Payload's JWT strategy loads it too, but authorisation must not depend on that),
 * so removing a membership or changing a role takes effect on the next request.
 */
const currentUser = async (
  req: PayloadRequest,
  tenant: AccountTenant,
  options: ResolvedOptions,
): Promise<RawUser | null> => {
  const session = req.user as (RawUser & { collection?: string }) | null

  if (!session || session.collection !== options.usersSlug) return null

  // A view-as token works only on the tenant it was issued for.
  const viewAs = getViewAs(session)
  if (viewAs && String(viewAs.tenant) !== String(tenant.id)) return null

  const fresh = (await req.payload.db.findOne({
    collection: options.usersSlug as CollectionSlug,
    where: { id: { equals: session.id } },
  })) as unknown as RawUser | null

  return fresh && canSignInOn(fresh, tenant.id, options) ? fresh : null
}

/**
 * The signed-in user of an account request, read fresh, or null when the token is missing,
 * expired or not a member of `tenant` in an account role. Checkout (PJ-31) uses it.
 */
export const resolveAccountUser = (
  req: PayloadRequest,
  tenant: AccountTenant,
  options: AccountAuthOptions = {},
): Promise<RawUser | null> => currentUser(req, tenant, resolveOptions(options))

const me: Handler = async ({ options, req, tenant }) => {
  const user = await currentUser(req, tenant, options)
  if (!user) throw new AccountAuthError(ERRORS.notAuthenticated)

  // The banner reads this: no personal data beyond the name the user already shows on the site.
  const viewAs = getViewAs(req.user)

  // A "Keep me signed in" session rolls: the site replaces its cookie with the new token.
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]
  const renewed =
    bearer && !viewAs
      ? await renewRollingSession({
          maxSeconds: sessionSeconds(tenant as never, true),
          payload: req.payload,
          token: bearer,
          userID: user.id,
          usersSlug: options.usersSlug,
        })
      : null

  return accountResponse({
    ...(viewAs ? { viewAs: { expiresAt: new Date(viewAs.expiresAt).toISOString() } } : {}),
    ...(renewed
      ? { session: { exp: renewed.exp, expiresIn: renewed.expiresIn, token: renewed.token } }
      : {}),
    user: publicUser(user, tenant.id),
  })
}

const logout: Handler = async ({ options, req, tenant }) => {
  // Logging out is idempotent: a missing or expired token still answers 200, so the site can
  // always clear its cookie.
  if (await currentUser(req, tenant, options)) {
    // Signing out of a view-as session is the same as exiting it, and is logged.
    if (await exitViewAs({ req, usersSlug: options.usersSlug })) return accountResponse(SUBMITTED_OK)

    await logoutOperation({
      collection: req.payload.collections[options.usersSlug as CollectionSlug],
      req,
    })
  }

  return accountResponse(SUBMITTED_OK)
}

const forgotPassword: Handler = async ({ options, req, tenant }) => {
  await assertNotViewingAs(req, 'account.forgot-password')
  const body = await readBody(req)
  const email = normaliseEmail(body.email)

  // The answer never depends on whether the account exists.
  if (!email) return accountResponse(SUBMITTED_OK)

  await enforceRateLimit({ action: 'forgot-password', identifier: email, options, req, tenant })

  const user = await findUserByEmail(req.payload, options, email)
  if (!user || !canSignInOn(user, tenant.id, options)) return accountResponse(SUBMITTED_OK)

  const base = tenantSiteURL(tenant)
  if (!base) {
    req.payload.logger.error(`account-auth: tenant ${tenant.slug} has no domain for reset links`)

    return accountResponse(SUBMITTED_OK)
  }

  const token = await req.payload.forgotPassword({
    collection: options.usersSlug as CollectionSlug,
    data: { email },
    disableEmail: true,
    overrideAccess: true,
  })

  if (token) {
    const name = tenant.name ?? tenant.slug
    const url = `${base}${options.resetPasswordPath}?token=${encodeURIComponent(token)}`

    await sendAccountEmail({
      doc: { resetLink: url },
      event: 'account-password-reset',
      fallback: {
        intro: `Use this link to choose a new password for your ${name} account. It expires in an hour.`,
        label: 'Reset my password',
        payload: req.payload,
        subject: `Reset your ${name} password`,
        tenant,
        to: email,
        url,
      },
      payload: req.payload,
      tenant,
      to: email,
    })
  }

  return accountResponse(SUBMITTED_OK)
}

const resetPassword: Handler = async ({ options, req, tenant }) => {
  await assertNotViewingAs(req, 'account.reset-password')
  const body = await readBody(req)
  const password = readPassword(body)

  await enforceRateLimit({ action: 'reset-password', options, req, tenant })

  const owner = await findByToken(req.payload, options, 'resetPasswordToken', body.token)

  if (!owner || !canSignInOn(owner, tenant.id, options)) {
    throw new AccountAuthError(ERRORS.invalidToken)
  }

  try {
    // Payload expires the token as it uses it, so a second attempt finds nothing.
    await req.payload.resetPassword({
      collection: options.usersSlug as CollectionSlug,
      data: { password, token: body.token as string },
      overrideAccess: true,
    })
  } catch (error) {
    if (statusOf(error) < 500) throw new AccountAuthError(ERRORS.invalidToken)
    throw error
  }

  return accountResponse(SUBMITTED_OK)
}

const register: Handler = async ({ options, req, tenant }) => {
  await assertNotViewingAs(req, 'account.register')
  const body = await readBody(req)
  const email = normaliseEmail(body.email)

  if (!email) throw new AccountAuthError(ERRORS.invalidBody)

  const password = readPassword(body)

  await enforceRateLimit({ action: 'register', identifier: email, options, req, tenant })

  // PJ-143: the same bot check as sign-in and the public forms, before any account lookup, so a
  // refusal says nothing about whether an address has an account. Fails closed without a secret.
  // Loaded here because sign-in.ts imports this file.
  const { checkTurnstile, requestIP } = await import('./sign-in')
  await checkTurnstile(options, body, requestIP(req.headers))

  // S-137: the same throwaway-domain check as employer sign-up, on the same tenant setting. It
  // reads only the address, before any account lookup, so the refusal says nothing about whether
  // an account exists.
  const signup = readEmployerSignupSettings(tenant as unknown as Record<string, unknown>)
  if (signup.blockDisposableEmails && isDisposableEmail(email, signup.extraDisposableDomains)) {
    throw new AccountAuthError(ERRORS.disposableEmail)
  }

  await registerAccountUser({
    email,
    firstName: readOptionalName(body.firstName),
    lastName: readOptionalName(body.lastName),
    options,
    password,
    payload: req.payload,
    role: 'seeker',
    tenant,
  })

  // The same answer whether the address is new or already registered.
  return accountResponse(SUBMITTED_OK, 202)
}

/** Hosts without the Postgres pool verify through Payload; it cannot say who won a race. */
const verifyWithPayload = async (
  req: PayloadRequest,
  options: ResolvedOptions,
  token: string,
): Promise<boolean> => {
  if ((req.payload.db as unknown as { pool?: unknown }).pool) return false

  try {
    await req.payload.verifyEmail({ collection: options.usersSlug as CollectionSlug, token })
  } catch (error) {
    if (statusOf(error) < 500) return false
    throw error
  }

  return true
}

const verifyEmail: Handler = async ({ options, req, tenant }) => {
  await assertNotViewingAs(req, 'account.verify-email')
  const body = await readBody(req)
  // PJ-144: whoever registered the address chose its first password, and may not own the inbox.
  // The person who holds the emailed token chooses the password that counts, so it is part of the
  // request and replaces the first one. A bad password is refused before the token is touched.
  const password = readPassword(body)

  await enforceRateLimit({ action: 'verify-email', options, req, tenant })

  const owner = await findByToken(req.payload, options, '_verificationToken', body.token)

  if (!owner || !canSignInOn(owner, tenant.id, options)) {
    throw new AccountAuthError(ERRORS.invalidToken)
  }

  // PJ-149: a link works for seven days. The answer is different from "invalid" so the page can
  // offer a new one; the token is a secret only the inbox holds, so saying it expired reveals nothing.
  if (isVerificationTokenExpired(owner)) throw new AccountAuthError(ERRORS.tokenExpired)

  // One statement spends the token and confirms the address, so it works once and only the
  // request that did it sends the welcome email.
  const spent = await spendVerificationToken(req.payload, options.usersSlug, body.token as string)

  if (spent === null && !(await verifyWithPayload(req, options, body.token as string))) {
    throw new AccountAuthError(ERRORS.invalidToken)
  }

  // Only the request that spent the token gets here, so concurrent uses cannot race the update
  // (an update writes the whole document, which could put a spent token back).
  await req.payload.update({
    id: owner.id,
    collection: options.usersSlug as CollectionSlug,
    data: { password } as never,
    overrideAccess: true,
  })

  if (spent !== null) await sendWelcomeEmail(req.payload, options, tenant, owner)

  return accountResponse(SUBMITTED_OK)
}

/**
 * Ask for a new verification link (PJ-149). Turnstile and the rate limit apply as on `register`,
 * and the answer is the same whether or not the address has an unverified account here, so it
 * cannot be used to find out who is registered.
 */
const resendVerificationLink: Handler = async ({ options, req, tenant }) => {
  await assertNotViewingAs(req, 'account.resend-verification')
  const body = await readBody(req)
  const email = normaliseEmail(body.email)

  if (!email) throw new AccountAuthError(ERRORS.invalidBody)

  await enforceRateLimit({ action: 'resend-verification', identifier: email, options, req, tenant })

  const { checkTurnstile, requestIP } = await import('./sign-in')
  await checkTurnstile(options, body, requestIP(req.headers))

  if (!tenantSiteURL(tenant)) throw new AccountAuthError(ERRORS.tenantNotConfigured)

  const existing = await findUserByEmail(req.payload, options, email)

  if (existing && canSignInOn(existing, tenant.id, options)) {
    const role = getTenantRole(existing, tenant.id)

    if (role && isUnverifiedMemberOf(existing, tenant.id, role)) {
      await resendVerification(req.payload, options, tenant, existing)
    }
  }

  return accountResponse(SUBMITTED_OK, 202)
}

/**
 * View as user (PJ-119). The site swaps the one-time code from the admin for the view-as token.
 * Needs the site key, like every account endpoint, and the code only works on its own tenant.
 */
const viewAsRedeem: Handler = async ({ options, req, tenant }) => {
  const body = await readBody(req)

  await enforceRateLimit({ action: 'view-as-redeem', options, req, tenant })

  const result = await redeemViewAsCode({
    accountRoles: options.accountRoles,
    code: body.code,
    payload: req.payload,
    tenantID: tenant.id,
    usersSlug: options.usersSlug,
  })

  if (!result) throw new AccountAuthError(ERRORS.invalidToken)

  return accountResponse({
    expiresIn: result.expiresIn,
    token: result.token,
    user: publicUser(result.user as unknown as RawUser, tenant.id),
    viewAs: true,
  })
}

/** End a view-as session. Always answers 200 so the site can always clear its cookies. */
const viewAsExit: Handler = async ({ options, req, tenant }) => {
  const viewAs = getViewAs(req.user)

  if (viewAs && String(viewAs.tenant) === String(tenant.id)) {
    await exitViewAs({ req, usersSlug: options.usersSlug })
  }

  return accountResponse(SUBMITTED_OK)
}

/** The account auth endpoints, to add to the tenants collection's `endpoints`. */
export const accountAuthEndpoints = (incoming: AccountAuthOptions = {}): Endpoint[] => {
  const options = resolveOptions(incoming)

  return [
    endpoint(options, 'post', 'login', login),
    endpoint(options, 'post', 'logout', logout),
    endpoint(options, 'get', 'me', me),
    endpoint(options, 'post', 'forgot-password', forgotPassword),
    endpoint(options, 'post', 'reset-password', resetPassword),
    endpoint(options, 'post', 'register', register),
    endpoint(options, 'post', 'verify-email', verifyEmail),
    endpoint(options, 'post', 'resend-verification', resendVerificationLink),
    endpoint(options, 'post', 'view-as/redeem', viewAsRedeem),
    endpoint(options, 'post', 'view-as/exit', viewAsExit),
  ]
}
