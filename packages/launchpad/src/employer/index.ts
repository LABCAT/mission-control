import { safeReturnPath, type SignInClient } from '../sign-in'

/**
 * The employer side of sign-up (PJ-82; stories S-025, S-060, S-063). The CMS owns every rule: who
 * may sign up, what a duplicate organisation means, and who may join. This only forwards the
 * form and turns the answer into a code a page can show. The endpoints are the PJ-29 ones, under
 * `/api/tenants/:slug/` with the site key.
 */

export const EMPLOYER_SIGNUP_PATH = '/employer/sign-up'
/** The CMS emails links to these two paths (`invitePath` and `joinRequestPath` defaults). */
export const ACCEPT_INVITE_PATH = '/account/accept-invite'
export const JOIN_REQUEST_PATH = '/account/join-request'

export const ORGANISATION_KINDS = ['employer', 'agency'] as const
export type OrganisationKind = (typeof ORGANISATION_KINDS)[number]

export const isOrganisationKind = (value: unknown): value is OrganisationKind =>
  typeof value === 'string' && (ORGANISATION_KINDS as readonly string[]).includes(value)

/** The bot trap field the CMS looks for (`FORM_HONEYPOT_FIELD`): a person never fills it in. */
export const HONEYPOT_FIELD = 'rp-website'

type CmsResult = { body: null | Record<string, any>; status: number }

const call = async (
  client: SignInClient,
  action: string,
  body: Record<string, unknown>,
  ip?: null | string,
): Promise<CmsResult> => {
  let response: Response
  try {
    response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/tenants/${encodeURIComponent(client.tenantSlug)}/${action}`,
      {
        body: JSON.stringify(body),
        headers: {
          'content-type': 'application/json',
          'x-site-key': client.siteKey,
          ...(ip ? { 'x-end-user-ip': ip } : {}),
        },
        method: 'POST',
      },
    )
  } catch {
    // The CMS could not be reached: the same answer as one that failed, never a thrown error.
    return { body: null, status: 0 }
  }

  return { body: (await response.json().catch(() => null)) as CmsResult['body'], status: response.status }
}

const codeOf = (body: CmsResult['body']): string | undefined =>
  typeof body?.error?.code === 'string' ? body.error.code : undefined

export type EmployerSignupResult =
  | { ok: true }
  | { error: 'disposable_email' | 'invalid_request' | 'rate_limited' | 'turnstile_failed' | 'unavailable' }

/**
 * The "Post a job" sign-up. The CMS answers 202 whether or not the address already has an
 * account, so neither does this.
 */
export const requestEmployerSignup = async (
  client: SignInClient,
  input: {
    email: string
    firstName?: string
    honeypot?: string
    ip?: null | string
    keepSignedIn?: boolean
    kind: OrganisationKind
    lastName?: string
    organisationName: string
    returnTo?: null | string
    turnstileToken: string
  },
): Promise<EmployerSignupResult> => {
  const { body, status } = await call(
    client,
    'employer-signup',
    {
      email: input.email,
      firstName: input.firstName || undefined,
      keepSignedIn: input.keepSignedIn === true,
      kind: input.kind,
      lastName: input.lastName || undefined,
      organisationName: input.organisationName,
      returnTo: safeReturnPath(input.returnTo) ?? undefined,
      turnstileToken: input.turnstileToken,
      [HONEYPOT_FIELD]: input.honeypot || undefined,
    },
    input.ip,
  )

  if (status === 202) return { ok: true }
  if (status === 429) return { error: 'rate_limited' }
  const code = codeOf(body)
  if (code === 'turnstile_failed') return { error: 'turnstile_failed' }
  if (code === 'disposable_email') return { error: 'disposable_email' }
  if (status === 400) return { error: 'invalid_request' }

  return { error: 'unavailable' }
}

export type AcceptInviteResult =
  | { expiresIn: number; ok: true; token: string }
  | {
      error:
        | 'account_unavailable'
        | 'invalid_password'
        | 'invalid_request'
        | 'invalid_token'
        | 'members_disabled'
        | 'rate_limited'
        | 'unavailable'
    }

/** Join an organisation with the emailed invite token. A new account sets a password; the CMS signs the person in. */
export const acceptOrganisationInvite = async (
  client: SignInClient,
  input: { firstName?: string; ip?: null | string; lastName?: string; password?: string; token: string },
): Promise<AcceptInviteResult> => {
  const { body, status } = await call(
    client,
    'organisation/invites/accept',
    {
      firstName: input.firstName || undefined,
      lastName: input.lastName || undefined,
      password: input.password || undefined,
      token: input.token,
    },
    input.ip,
  )

  if (status === 200 && typeof body?.token === 'string' && typeof body.expiresIn === 'number') {
    return { expiresIn: body.expiresIn, ok: true, token: body.token }
  }
  if (status === 429) return { error: 'rate_limited' }

  const code = codeOf(body)
  if (
    code === 'account_unavailable' ||
    code === 'invalid_password' ||
    code === 'invalid_token' ||
    code === 'members_disabled'
  ) {
    return { error: code }
  }
  if (status === 400) return { error: 'invalid_request' }

  return { error: 'unavailable' }
}

export type JoinDecision = 'approve' | 'deny'

export const isJoinDecision = (value: unknown): value is JoinDecision => value === 'approve' || value === 'deny'

export type JoinRequestResult =
  | { decision: JoinDecision; ok: true }
  | { error: 'invalid_request' | 'invalid_token' | 'rate_limited' | 'request_unavailable' | 'unavailable' }

/** The existing owner answers a join request with the emailed token. The CMS spends the token. */
export const respondToJoinRequest = async (
  client: SignInClient,
  input: { decision: JoinDecision; ip?: null | string; token: string },
): Promise<JoinRequestResult> => {
  const { body, status } = await call(
    client,
    'organisation/join-requests/respond',
    { decision: input.decision, token: input.token },
    input.ip,
  )

  if (status === 200) return { decision: input.decision, ok: true }
  if (status === 429) return { error: 'rate_limited' }

  const code = codeOf(body)
  if (code === 'invalid_token' || code === 'request_unavailable') return { error: code }
  if (status === 400) return { error: 'invalid_request' }

  return { error: 'unavailable' }
}

/** Where the account emails land (the CMS `verifyEmailPath` default) and the seeker sign-up form. */
export const REGISTER_PATH = '/account/register'
export const VERIFY_EMAIL_PATH = '/account/verify-email'
export const RESET_PASSWORD_PATH = '/account/reset-password'

export type RegisterSeekerResult =
  | { ok: true }
  | {
      error:
        | 'disposable_email'
        | 'invalid_password'
        | 'invalid_request'
        | 'rate_limited'
        | 'turnstile_failed'
        | 'unavailable'
    }

/** A seeker's optional account (S-074). The CMS answers 202 whether or not the address is new. */
export const registerSeeker = async (
  client: SignInClient,
  input: {
    email: string
    firstName?: string
    ip?: null | string
    lastName?: string
    password: string
    turnstileToken: string
  },
): Promise<RegisterSeekerResult> => {
  const { body, status } = await call(
    client,
    'account/register',
    {
      email: input.email,
      firstName: input.firstName || undefined,
      lastName: input.lastName || undefined,
      password: input.password,
      turnstileToken: input.turnstileToken,
    },
    input.ip,
  )

  if (status === 202) return { ok: true }
  if (status === 429) return { error: 'rate_limited' }

  const code = codeOf(body)
  if (code === 'disposable_email' || code === 'invalid_password' || code === 'turnstile_failed') return { error: code }
  if (status === 400) return { error: 'invalid_request' }

  return { error: 'unavailable' }
}

export type VerifyEmailResult =
  | { ok: true }
  | { error: 'invalid_password' | 'invalid_token' | 'rate_limited' | 'token_expired' | 'unavailable' }

/**
 * Confirms the address with the emailed token and the password the owner chooses (S-075, PJ-144).
 * The CMS replaces the password set at registration and spends the token.
 */
export const verifySeekerEmail = async (
  client: SignInClient,
  input: { ip?: null | string; password: string; token: string },
): Promise<VerifyEmailResult> => {
  const { body, status } = await call(client, 'account/verify-email', { password: input.password, token: input.token }, input.ip)

  if (status === 200) return { ok: true }
  if (status === 429) return { error: 'rate_limited' }
  if (codeOf(body) === 'invalid_password') return { error: 'invalid_password' }
  // PJ-149: the link is older than seven days; the page offers a new one.
  if (codeOf(body) === 'token_expired') return { error: 'token_expired' }
  if (status === 400 || codeOf(body) === 'invalid_token') return { error: 'invalid_token' }

  return { error: 'unavailable' }
}

export type ResendVerificationResult =
  | { ok: true }
  | { error: 'invalid_request' | 'rate_limited' | 'turnstile_failed' | 'unavailable' }

/**
 * Asks for a new verification link (PJ-149). The CMS answers 202 whether or not the address has an
 * account waiting to be confirmed, so nothing here can tell the two apart.
 */
export const resendVerificationEmail = async (
  client: SignInClient,
  input: { email: string; ip?: null | string; turnstileToken: string },
): Promise<ResendVerificationResult> => {
  const { body, status } = await call(
    client,
    'account/resend-verification',
    { email: input.email, turnstileToken: input.turnstileToken },
    input.ip,
  )

  if (status === 202) return { ok: true }
  if (status === 429) return { error: 'rate_limited' }
  if (codeOf(body) === 'turnstile_failed') return { error: 'turnstile_failed' }
  if (status === 400) return { error: 'invalid_request' }

  return { error: 'unavailable' }
}

export type ResetPasswordResult =
  | { ok: true }
  | { error: 'invalid_password' | 'invalid_token' | 'rate_limited' | 'unavailable' }

/**
 * Chooses a new password with the emailed token (S-077). The CMS spends the token and signs out
 * every open session; it answers `invalid_token` for an expired, used or other-site token.
 */
export const resetSeekerPassword = async (
  client: SignInClient,
  input: { ip?: null | string; password: string; token: string },
): Promise<ResetPasswordResult> => {
  const { body, status } = await call(
    client,
    'account/reset-password',
    { password: input.password, token: input.token },
    input.ip,
  )

  if (status === 200) return { ok: true }
  if (status === 429) return { error: 'rate_limited' }

  const code = codeOf(body)
  if (code === 'invalid_password') return { error: 'invalid_password' }
  if (code === 'invalid_token') return { error: 'invalid_token' }
  if (status === 400) return { error: 'invalid_token' }

  return { error: 'unavailable' }
}

export * from './team'

export * from './applications'
