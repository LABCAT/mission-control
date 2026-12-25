import type { CollectionSlug, Endpoint, Payload, PayloadRequest } from 'payload'

import {
  AccountAuthError,
  accountResponse,
  canSignInOn,
  endpoint,
  enforceRateLimit,
  ERRORS,
  findUserByEmail,
  normaliseEmail,
  publicUser,
  readBody,
  resolveOptions,
  sendWelcomeEmail,
  tenantSiteURL,
  type AccountAuthOptions,
  type AccountTenant,
  type Handler,
  type RawUser,
  type ResolvedOptions,
} from './account-auth'
import { confirmUserAddress } from './account-verified'
import { issueSession, sessionSeconds } from './account-sessions'
import { createTenantEmailSender } from './email'
import {
  TURNSTILE_TOKEN_FIELD,
  verifyTurnstileWithCloudflare,
} from './forms'
import { atomicKV } from './kv-atomic'
import { assertNotViewingAs } from './view-as'

/**
 * Email sign-in (PJ-109): one email carries a magic link and a 6-digit code. The link finishes
 * the sign-in on the same device, the code on another one. Passwords stay an option beside it.
 *
 * - The code is 6 digits, lasts 15 minutes and works once. Five wrong guesses spend it.
 * - Asking again within 30 seconds sends nothing new, and the answer is the same either way, so
 *   the endpoint never says whether an address has an account.
 * - Only the hashes of the code and the link token are stored (`payload.kv`, no table), keyed by
 *   tenant and address, so the same address on two tenants has two separate codes.
 * - Using either the code or the link spends both.
 *
 * Event raised for the email templates (PJ-50/PJ-51): `account.sign_in_code`, with the variables in
 * `SignInEmailDoc`.
 */

export const SIGN_IN_EVENT = 'account.sign_in_code'
export const SIGN_IN_CODE_TTL_SECONDS = 15 * 60
export const SIGN_IN_RESEND_SECONDS = 30
export const SIGN_IN_MAX_ATTEMPTS = 5
/** Code guesses allowed per address and site in a day, however many codes were asked for. */
export const SIGN_IN_MAX_GUESSES_PER_DAY = 20
const GUESS_WINDOW_MS = 24 * 60 * 60 * 1000

/** The variables the sign-in code email can use. */
export type SignInEmailDoc = {
  /** The 6-digit code, for another device. */
  code: string
  /** Minutes the code and link stay valid. */
  expiresInMinutes: number
  /** The magic link, for this device. Opens a page with one button, so a mail scanner cannot spend it. */
  link: string
  siteUrl: string
  tenant: { id: number | string; name: string; slug: string }
  to: string
}

/** Same shape as `sendTemplate(event, doc)` from the email core (PJ-50). */
export type SignInEmailSender = (event: typeof SIGN_IN_EVENT, doc: SignInEmailDoc) => Promise<unknown>

type CodeRecord = {
  attempts: number
  codeHash: string
  email: string
  expiresAt: number
  issuedAt: number
  keepSignedIn: boolean
  returnTo: null | string
  tokenHash: string
}

const RECORD_PREFIX = 'mc:sign-in:'
const TOKEN_PREFIX = 'mc:sign-in-token:'
const GUESS_PREFIX = 'mc:sign-in-guesses:'

const encoder = new TextEncoder()

const sha256Hex = async (value: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

const sameText = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false

  let difference = 0
  for (let index = 0; index < a.length; index++) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
  }

  return difference === 0
}

/** Six digits, uniformly (rejection sampling, so there is no modulo bias). */
export const generateSignInCode = (): string => {
  const limit = 4_294_000_000 // the largest multiple of 1,000,000 below 2^32

  for (;;) {
    const [value] = crypto.getRandomValues(new Uint32Array(1)) as Uint32Array
    if (value! < limit) return String(value! % 1_000_000).padStart(6, '0')
  }
}

const generateToken = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

const recordKey = async (tenantID: number | string, email: string): Promise<string> =>
  `${RECORD_PREFIX}${await sha256Hex(`${tenantID}:${email}`)}`

/**
 * The stored form of a six-digit code: an HMAC keyed with the server secret, so reading the kv
 * table is not enough to try the million possible codes offline.
 */
const codeHashOf = async (
  payload: Payload,
  tenantID: number | string,
  email: string,
  code: string,
): Promise<string> => {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(payload.secret),
    { hash: 'SHA-256', name: 'HMAC' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`code:${tenantID}:${email}:${code}`),
  )

  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** A same-site path only: nothing that can send the visitor to another site after sign-in. */
export const safeReturnPath = (value: unknown): null | string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 500) return null
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return null

  return value
}

const escapeHTML = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

/** The email engine's event for the sign-in code (PJ-142); the template is the tenant's. */
const SIGN_IN_TEMPLATE_EVENT = 'account-sign-in-code'

/**
 * The default sender: the tenant's `account-sign-in-code` template inside the tenant's layout,
 * through `sendTemplate` (so the sender, the email log and the non-production redirect apply).
 * Where the email engine is off the code goes out as a plain message, still in the layout.
 */
const defaultSignInEmail = (payload: Payload, tenant: AccountTenant): SignInEmailSender => {
  const engine = (payload.config.custom as { payloadJobs?: { email?: unknown } } | undefined)?.payloadJobs?.email
  if (!engine) return inlineSignInEmail(payload, tenant)

  return async (_event, doc) => {
    // Loaded here, not at the top: the email engine imports collections that import this file.
    const { sendTemplate } = await import('./email-engine/send')
    const result = await sendTemplate(
      payload,
      SIGN_IN_TEMPLATE_EVENT,
      {
        code: doc.code,
        expiresInMinutes: String(doc.expiresInMinutes),
        link: doc.link,
        siteName: doc.tenant.name,
        to: doc.to,
      },
      { tenant: tenant.id, to: doc.to },
    )

    if (result.status === 'failed') {
      payload.logger.error(`account-auth: could not send the sign-in email: ${result.error ?? 'unknown error'}`)
    }

    return result
  }
}

/** Plain email for a host without the email engine. Values are escaped; the layout is the tenant's. */
const inlineSignInEmail = (payload: Payload, tenant: AccountTenant): SignInEmailSender => {
  const send = createTenantEmailSender(payload)

  return async (_event, doc) => {
    const { wrapInTenantLayout } = await import('./email-engine/send')
    const body =
      `<p>Your ${escapeHTML(doc.tenant.name)} sign-in code is <strong>${escapeHTML(doc.code)}</strong>.</p>` +
      `<p>Or <a href="${escapeHTML(doc.link)}">sign in with this link</a> on this device.</p>` +
      `<p>The code and the link work once and expire in ${doc.expiresInMinutes} minutes. ` +
      'If you did not ask for this, you can ignore this email.</p>'

    return send({
      html: (await wrapInTenantLayout(payload, tenant.id, body)).html,
      subject: `Your ${doc.tenant.name} sign-in code: ${doc.code}`.replace(/[\r\n]+/g, ' '),
      tenant,
      to: doc.to,
    })
  }
}

export const checkTurnstile = async (
  options: ResolvedOptions,
  body: Record<string, unknown>,
  remoteIp: null | string,
): Promise<void> => {
  const config = options.turnstile
  if (config?.enabled === false) return

  const secret = config?.secret?.()
  const token = body[TURNSTILE_TOKEN_FIELD] ?? body.turnstileToken

  // No secret fails closed, as for the public forms: an unchecked sign-in is worse than an
  // unavailable one.
  if (!secret || typeof token !== 'string' || !token || token.length > 2048) {
    throw new AccountAuthError({
      code: 'turnstile_failed',
      message: 'Complete the verification and try again.',
      status: 400,
    })
  }

  const result = await (config?.verify ?? verifyTurnstileWithCloudflare)({
    remoteIp: remoteIp && remoteIp !== 'unknown' ? remoteIp : null,
    secret,
    token,
  })

  if (!result.success) {
    throw new AccountAuthError({
      code: 'turnstile_failed',
      message: 'Complete the verification and try again.',
      status: 400,
    })
  }
}

export const requestIP = (headers: Headers): null | string =>
  headers.get('x-end-user-ip')?.trim() || headers.get('cf-connecting-ip')?.trim() || null

const invalidCode = new AccountAuthError({
  code: 'invalid_code',
  message: 'This code or link is invalid or has expired. Ask for a new one.',
  status: 400,
})

/**
 * Email a sign-in code and link to `email` for `tenant`, as the request-code endpoint does once its
 * checks pass. Answers nothing: an unknown address, a wrong tenant and a request inside the resend
 * window all end quietly, so the caller's reply never says whether the address has an account.
 * The employer sign-up (PJ-29) calls it after creating the user, so the one email verifies the
 * address and signs in, and the visitor does not need a second Turnstile token.
 */
export const issueSignInCode = async ({
  email,
  keepSignedIn = false,
  options,
  req,
  returnTo,
  tenant,
}: {
  email: string
  keepSignedIn?: boolean
  options: ResolvedOptions
  req: PayloadRequest
  returnTo: null | string
  tenant: AccountTenant
}): Promise<void> => {
  const base = tenantSiteURL(tenant)
  if (!base) {
    req.payload.logger.error(`account-auth: tenant ${tenant.slug} has no domain for sign-in links`)

    return
  }

  const user = await findUserByEmail(req.payload, options, email)
  if (!user || !canSignInOn(user, tenant.id, options)) return

  const key = await recordKey(tenant.id, email)
  const existing = await req.payload.kv.get<CodeRecord>(key)
  const now = Date.now()

  // Asking again too soon sends nothing new: the first email is still on its way.
  if (existing && now - existing.issuedAt < SIGN_IN_RESEND_SECONDS * 1000) return

  const code = generateSignInCode()
  const token = generateToken()
  const tokenHash = await sha256Hex(`token:${token}`)

  const record = {
    attempts: 0,
    codeHash: await codeHashOf(req.payload, tenant.id, email, code),
    email,
    expiresAt: now + SIGN_IN_CODE_TTL_SECONDS * 1000,
    issuedAt: now,
    keepSignedIn,
    returnTo,
    tokenHash,
  } satisfies CodeRecord

  // Reserve the right to send in one atomic step: of several requests that arrive together, only
  // one stores its record and sends an email. Without the Postgres pool it is read-then-write.
  const atomic = atomicKV(req.payload)
  if (atomic) {
    if (!(await atomic.reserve(key, record, now - SIGN_IN_RESEND_SECONDS * 1000))) return
  } else {
    await req.payload.kv.set(key, record)
  }

  // A new request replaces the old code and link.
  if (existing) await req.payload.kv.delete(`${TOKEN_PREFIX}${existing.tokenHash}`)
  await req.payload.kv.set(`${TOKEN_PREFIX}${tokenHash}`, { key })

  const query = new URLSearchParams({ token })
  if (returnTo) query.set('returnTo', returnTo)

  const doc: SignInEmailDoc = {
    code,
    expiresInMinutes: SIGN_IN_CODE_TTL_SECONDS / 60,
    link: `${base}${options.signInPath}?${query.toString()}`,
    siteUrl: base,
    tenant: { id: tenant.id, name: tenant.name ?? tenant.slug, slug: tenant.slug },
    to: email,
  }

  try {
    await (options.sendEmail ?? defaultSignInEmail(req.payload, tenant))(SIGN_IN_EVENT, doc)
  } catch (error) {
    // The caller answers the same way, so an address cannot be probed. The failure is logged.
    req.payload.logger.error({ err: error, msg: 'account-auth: could not send the sign-in email' })
  }
}

const requestCode: Handler = async ({ options, req, tenant }) => {
  await assertNotViewingAs(req, 'account.sign-in-request')

  const body = await readBody(req)
  const email = normaliseEmail(body.email)
  if (!email) throw new AccountAuthError(ERRORS.invalidBody)

  await checkTurnstile(options, body, requestIP(req.headers))
  await enforceRateLimit({ action: 'sign-in-request', identifier: email, options, req, tenant })

  await issueSignInCode({
    email,
    keepSignedIn: body.keepSignedIn === true,
    options,
    req,
    returnTo: safeReturnPath(body.returnTo),
    tenant,
  })

  // Same answer whatever happened above.
  return accountResponse(
    {
      expiresInMinutes: SIGN_IN_CODE_TTL_SECONDS / 60,
      ok: true,
      resendAfterSeconds: SIGN_IN_RESEND_SECONDS,
    },
    202,
  )
}

const spend = async (payload: Payload, key: string, record: CodeRecord): Promise<void> => {
  await payload.kv.delete(key)
  await payload.kv.delete(`${TOKEN_PREFIX}${record.tokenHash}`)
}

/**
 * Take the record, once. Of any number of requests that hold the right code or link at the same
 * moment, only one gets it. Without the atomic path (not Postgres) it falls back to read-then-delete.
 */
const takeRecord = async (payload: Payload, key: string, record: CodeRecord): Promise<boolean> => {
  const atomic = atomicKV(payload)

  if (!atomic) {
    warnNotAtomic(payload)
    await payload.kv.delete(key)
    await payload.kv.delete(`${TOKEN_PREFIX}${record.tokenHash}`)

    return true
  }

  // Only the record that was checked: a re-request that replaced it in the meantime keeps its own.
  const taken = await atomic.take<CodeRecord>(key, {
    codeHash: record.codeHash,
    tokenHash: record.tokenHash,
  })
  if (taken) await payload.kv.delete(`${TOKEN_PREFIX}${record.tokenHash}`)

  return taken !== null
}

let warnedNotAtomic = false

/** Said once per isolate: without the Postgres pool the guess cap is only correct one request at a time. */
const warnNotAtomic = (payload: Payload): void => {
  if (warnedNotAtomic) return

  warnedNotAtomic = true
  payload.logger.warn('account-auth: sign-in codes are not counted atomically (no Postgres pool)')
}

const verifyCode: Handler = async ({ options, req, tenant }) => {
  await assertNotViewingAs(req, 'account.sign-in-verify')

  const body = await readBody(req)
  const token = typeof body.token === 'string' && body.token.length <= 200 ? body.token : null
  const email = normaliseEmail(body.email)
  const code = typeof body.code === 'string' ? body.code.trim() : ''

  // The link carries a token; the code needs the address it was sent to.
  if (!token && (!email || !/^\d{6}$/.test(code))) throw invalidCode

  await enforceRateLimit({ action: 'sign-in-verify', identifier: email, options, req, tenant })

  let key: null | string
  if (token) {
    const index = await req.payload.kv.get<{ key?: string }>(
      `${TOKEN_PREFIX}${await sha256Hex(`token:${token}`)}`,
    )
    key = typeof index?.key === 'string' ? index.key : null
  } else {
    key = await recordKey(tenant.id, email!)
  }

  const record = key ? await req.payload.kv.get<CodeRecord>(key) : null
  if (!key || !record) throw invalidCode

  // The index must belong to this record: a stale one (left by a concurrent re-request) is refused.
  if (token && !sameText(record.tokenHash, await sha256Hex(`token:${token}`))) throw invalidCode

  // A link token from another tenant is refused without being spent.
  if (key !== (await recordKey(tenant.id, record.email))) throw invalidCode

  if (record.expiresAt <= Date.now()) {
    await spend(req.payload, key, record)
    throw invalidCode
  }

  // A link token is unguessable. A 6-digit code is not, so every guess is counted BEFORE it is
  // compared, in one atomic step: parallel guesses cannot all read "0 so far".
  if (!token) {
    const atomic = atomicKV(req.payload)

    // The daily budget for this address survives a new code, so asking again does not reset it.
    // It is checked first, and only the code path is limited: the link still works.
    if (atomic) {
      const guesses = await atomic.countInWindow(
        `${GUESS_PREFIX}${await sha256Hex(`${tenant.id}:${record.email}`)}`,
        GUESS_WINDOW_MS,
        Date.now(),
      )

      // Over the budget answers exactly like an unknown address (400, same body, no header), so
      // nobody can tell from it whether the address has an account.
      if (guesses > SIGN_IN_MAX_GUESSES_PER_DAY) throw invalidCode
    } else {
      warnNotAtomic(req.payload)
    }

    const attempts = atomic
      ? await atomic.claimAttempt(key, SIGN_IN_MAX_ATTEMPTS, record.codeHash)
      : record.attempts + 1 <= SIGN_IN_MAX_ATTEMPTS
        ? record.attempts + 1
        : null

    if (attempts === null) {
      await spend(req.payload, key, record)
      throw invalidCode
    }

    if (!sameText(record.codeHash, await codeHashOf(req.payload, tenant.id, email!, code))) {
      if (attempts >= SIGN_IN_MAX_ATTEMPTS) {
        await spend(req.payload, key, record)
      } else if (!atomic) {
        await req.payload.kv.set(key, { ...record, attempts })
      }

      throw invalidCode
    }
  }

  // Spent before anything else happens, and only one request gets it.
  if (!(await takeRecord(req.payload, key, record))) throw invalidCode

  const user = await findUserByEmail(req.payload, options, record.email)
  if (!user || !canSignInOn(user, tenant.id, options)) throw invalidCode

  // Receiving the code proves the address, so it also confirms an account that was never verified.
  if ((user as { _verified?: boolean })._verified === false) {
    if (await confirmUserAddress(req.payload, options.usersSlug, user.id)) {
      // PJ-144: whoever created the account chose its password before the address was proven, and
      // may not be the owner of the address (anyone can register an address they do not own). The
      // person who just proved it by receiving the code has not seen that password, so it is
      // replaced by one nobody knows; they set their own in "sign-in options" or "forgot password".
      await req.payload.update({
        id: user.id,
        collection: options.usersSlug as CollectionSlug,
        data: { password: generateToken() } as never,
        overrideAccess: true,
      })
      await sendWelcomeEmail(req.payload, options, tenant, user)
    }
  }

  const session = await issueSession({
    keepSignedIn: record.keepSignedIn,
    payload: req.payload,
    seconds: sessionSeconds(tenant as never, record.keepSignedIn),
    userID: user.id,
    usersSlug: options.usersSlug,
  })

  return accountResponse({
    exp: session.exp,
    expiresIn: session.expiresIn,
    keepSignedIn: session.keepSignedIn,
    returnTo: record.returnTo,
    token: session.token,
    user: publicUser(user as RawUser, tenant.id),
  })
}

/** The sign-in endpoints, to add to the tenants collection's `endpoints` beside the account ones. */
export const signInEndpoints = (incoming: AccountAuthOptions = {}): Endpoint[] => {
  const options = resolveOptions(incoming)

  return [
    endpoint(options, 'post', 'sign-in/request', requestCode),
    endpoint(options, 'post', 'sign-in/verify', verifyCode),
  ]
}
