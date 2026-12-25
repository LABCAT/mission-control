import {
  ACCEPT_INVITE_PATH,
  acceptOrganisationInvite,
  EMPLOYER_SIGNUP_PATH,
  HONEYPOT_FIELD,
  isJoinDecision,
  isOrganisationKind,
  JOIN_REQUEST_PATH,
  REGISTER_PATH,
  registerSeeker,
  requestEmployerSignup,
  resendVerificationEmail,
  RESET_PASSWORD_PATH,
  resetSeekerPassword,
  respondToJoinRequest,
  VERIFY_EMAIL_PATH,
  verifySeekerEmail,
} from '@mission-control/launchpad/employer'
import {
  ACCOUNT_PATH,
  clearSignInEmailCookie,
  safeReturnPath,
  SIGN_IN_CODE_PATH,
  signInCookies,
  signInEmailCookie,
  type SignInClient,
} from '@mission-control/launchpad/sign-in'
import { isSameOriginPost } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'

/**
 * The form posts behind employer sign-up, the invite page and the join-request page (PJ-82;
 * S-025, S-060, S-063). Plain Request to Response functions, like the sign-in ones, so they run
 * without a Worker and work with JavaScript off. The Astro endpoints in `pages/` are one-line
 * wrappers.
 *
 * Every answer is a 303 back to a page. An error is a query value (`?error=code`), never the
 * address or a password. The emailed token is posted as a form field and goes back into a URL
 * only when the person can fix the form and try again (a typo in the password), where it is the
 * same link they were already sent.
 */
export type EmployerEnv = { CMS_URL?: string; SITE_KEY?: string }

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }

const clientFor = (env: EmployerEnv): null | SignInClient =>
  env.CMS_URL && env.SITE_KEY && siteTenant.slug
    ? { cmsUrl: env.CMS_URL, siteKey: env.SITE_KEY, tenantSlug: siteTenant.slug }
    : null

const redirect = (location: string, cookies: string[] = []): Response => {
  const headers = new Headers({ ...NO_STORE, location })
  for (const cookie of cookies) headers.append('set-cookie', cookie)

  return new Response(null, { headers, status: 303 })
}

const refused = (status: number, message: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${message}</title><p>${message}</p>`,
    { headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' }, status },
  )

const withQuery = (path: string, values: Record<string, null | string | undefined>): string => {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value) query.set(key, value)
  const text = query.toString()

  return text ? `${path}?${text}` : path
}

const field = (form: FormData, name: string, max = 500): string => {
  const value = form.get(name)

  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

const visitorIP = (request: Request): null | string => request.headers.get('cf-connecting-ip')?.trim() || null

const readForm = async (request: Request): Promise<FormData | null> => {
  try {
    return await request.formData()
  } catch {
    return null
  }
}

/** Shared start of every handler: the same-origin check, the configuration and the form. */
const open = async (
  request: Request,
  env: EmployerEnv,
): Promise<{ client: SignInClient; form: FormData } | { response: Response }> => {
  if (!isSameOriginPost(request)) return { response: refused(403, 'This request is not allowed.') }

  const client = clientFor(env)
  if (!client) return { response: refused(503, 'Sign-up is not configured.') }

  const form = await readForm(request)
  if (!form) return { response: refused(400, 'This request is not valid.') }

  return { client, form }
}

/** The "Post a job" form: one request creates the user and the organisation. */
export const handleEmployerSignup = async (request: Request, env: EmployerEnv): Promise<Response> => {
  const opened = await open(request, env)
  if ('response' in opened) return opened.response
  const { client, form } = opened

  const returnTo = safeReturnPath(field(form, 'returnTo'))
  const email = field(form, 'email', 254).toLowerCase()
  const organisationName = field(form, 'organisationName', 200)
  const kind = field(form, 'kind', 20)
  const back = (error: string) => redirect(withQuery(EMPLOYER_SIGNUP_PATH, { error, returnTo }))

  // The CMS would refuse these too; checking here saves a Turnstile token and a rate-limit hit.
  if (!email || !organisationName || !isOrganisationKind(kind)) return back('invalid_request')

  const result = await requestEmployerSignup(client, {
    email,
    firstName: field(form, 'firstName', 100),
    honeypot: field(form, HONEYPOT_FIELD, 200),
    ip: visitorIP(request),
    keepSignedIn: form.get('keepSignedIn') === 'on',
    kind,
    lastName: field(form, 'lastName', 100),
    organisationName,
    returnTo,
    turnstileToken: field(form, 'cf-turnstile-response', 2048),
  })

  if ('error' in result) return back(result.error)

  // The CMS has emailed a sign-in code, so the visitor finishes on the sign-in code page. The
  // address rides in the same short-lived HttpOnly cookie sign-in uses, never in the URL.
  return redirect(withQuery(SIGN_IN_CODE_PATH, { returnTo }), [
    signInEmailCookie({ email, secure: new URL(request.url).protocol === 'https:' }),
  ])
}

/** An invitee joins the organisation: a token from the email, and a password for a new account. */
export const handleAcceptInvite = async (request: Request, env: EmployerEnv): Promise<Response> => {
  const opened = await open(request, env)
  if ('response' in opened) return opened.response
  const { client, form } = opened

  const token = field(form, 'token', 200)
  if (!token) return redirect(withQuery(ACCEPT_INVITE_PATH, { error: 'invalid_token' }))

  // A mistake the person can fix keeps the link; anything else drops it.
  const retry = (error: string) => redirect(withQuery(ACCEPT_INVITE_PATH, { error, token }))

  const password = String(form.get('password') ?? '')
  // Wrong on the page: nothing is sent, so the invite is not spent on a typo.
  if (password !== String(form.get('passwordAgain') ?? '')) return retry('password_mismatch')

  const result = await acceptOrganisationInvite(client, {
    firstName: field(form, 'firstName', 100),
    ip: visitorIP(request),
    lastName: field(form, 'lastName', 100),
    password: password || undefined,
    token,
  })

  if ('error' in result) {
    return result.error === 'invalid_password' || result.error === 'rate_limited'
      ? retry(result.error)
      : redirect(withQuery(ACCEPT_INVITE_PATH, { error: result.error }))
  }

  const secure = new URL(request.url).protocol === 'https:'

  return redirect(ACCOUNT_PATH, [
    ...signInCookies({ expiresIn: result.expiresIn, secure, token: result.token }),
    clearSignInEmailCookie({ secure }),
  ])
}

/** The existing owner's answer to a join request, from the confirm page. */
export const handleJoinRequest = async (request: Request, env: EmployerEnv): Promise<Response> => {
  const opened = await open(request, env)
  if ('response' in opened) return opened.response
  const { client, form } = opened

  const decision = field(form, 'decision', 10)
  const token = field(form, 'token', 200)
  if (!token || !isJoinDecision(decision)) return redirect(withQuery(JOIN_REQUEST_PATH, { error: 'invalid_token' }))

  const result = await respondToJoinRequest(client, { decision, ip: visitorIP(request), token })
  if ('error' in result) return redirect(withQuery(JOIN_REQUEST_PATH, { error: result.error }))

  return redirect(withQuery(JOIN_REQUEST_PATH, { done: result.decision }))
}

/** A seeker creates an optional account with a password (S-074). The CMS emails a verification link. */
export const handleRegister = async (request: Request, env: EmployerEnv): Promise<Response> => {
  const opened = await open(request, env)
  if ('response' in opened) return opened.response
  const { client, form } = opened

  const email = field(form, 'email', 254).toLowerCase()
  const password = String(form.get('password') ?? '')
  const back = (error: string) => redirect(withQuery(REGISTER_PATH, { error }))

  if (!email) return back('invalid_request')
  // Wrong on the page: nothing is sent.
  if (password !== String(form.get('passwordAgain') ?? '')) return back('password_mismatch')

  const result = await registerSeeker(client, {
    email,
    firstName: field(form, 'firstName', 100),
    ip: visitorIP(request),
    lastName: field(form, 'lastName', 100),
    password,
    turnstileToken: field(form, 'cf-turnstile-response', 2048),
  })
  if ('error' in result) return back(result.error)

  return redirect(withQuery(REGISTER_PATH, { done: '1' }))
}

/** The verification page's button: spends the emailed token and sends the seeker to sign in. */
export const handleVerifyEmail = async (request: Request, env: EmployerEnv): Promise<Response> => {
  const opened = await open(request, env)
  if ('response' in opened) return opened.response
  const { client, form } = opened

  const token = field(form, 'token', 200)
  if (!token) return redirect(withQuery(VERIFY_EMAIL_PATH, { error: 'invalid_token' }))

  const retry = (error: string) => redirect(withQuery(VERIFY_EMAIL_PATH, { error, token }))

  // Wrong on the page: nothing is sent, so the token is not spent on a typo.
  const password = String(form.get('password') ?? '')
  if (password !== String(form.get('passwordAgain') ?? '')) return retry('password_mismatch')

  const result = await verifySeekerEmail(client, { ip: visitorIP(request), password, token })
  if ('error' in result) {
    return result.error === 'invalid_password' || result.error === 'rate_limited'
      ? retry(result.error)
      : redirect(withQuery(VERIFY_EMAIL_PATH, { error: result.error }))
  }

  return redirect(withQuery(VERIFY_EMAIL_PATH, { done: '1' }))
}

/**
 * The verification page's "send me a new link" form (PJ-149). It posts the address and the
 * Turnstile token; the page says the same thing whether or not the address has an account to
 * confirm.
 */
export const handleResendVerification = async (request: Request, env: EmployerEnv): Promise<Response> => {
  const opened = await open(request, env)
  if ('response' in opened) return opened.response
  const { client, form } = opened

  const email = field(form, 'email', 254).toLowerCase()
  if (!email) return redirect(withQuery(VERIFY_EMAIL_PATH, { error: 'resend_invalid_request' }))

  const result = await resendVerificationEmail(client, {
    email,
    ip: visitorIP(request),
    turnstileToken: field(form, 'cf-turnstile-response', 2048),
  })
  if ('error' in result) return redirect(withQuery(VERIFY_EMAIL_PATH, { error: `resend_${result.error}` }))

  return redirect(withQuery(VERIFY_EMAIL_PATH, { resent: '1' }))
}

/**
 * The reset page's form: the emailed token and the new password, twice. A typo or a weak password
 * keeps the link so the person can try again; a token that is not valid drops it. The redirect is
 * always one of this page's own addresses, whatever the form carries.
 */
export const handleResetPassword = async (request: Request, env: EmployerEnv): Promise<Response> => {
  const opened = await open(request, env)
  if ('response' in opened) return opened.response
  const { client, form } = opened

  const token = field(form, 'token', 200)
  if (!token) return redirect(withQuery(RESET_PASSWORD_PATH, { error: 'invalid_token' }))

  const retry = (error: string) => redirect(withQuery(RESET_PASSWORD_PATH, { error, token }))

  const password = String(form.get('password') ?? '')
  // Wrong on the page: nothing is sent, so the token is not spent on a typo.
  if (password !== String(form.get('passwordAgain') ?? '')) return retry('password_mismatch')

  const result = await resetSeekerPassword(client, { ip: visitorIP(request), password, token })
  if ('error' in result) {
    return result.error === 'invalid_password' || result.error === 'rate_limited'
      ? retry(result.error)
      : redirect(withQuery(RESET_PASSWORD_PATH, { error: result.error }))
  }

  return redirect(withQuery(RESET_PASSWORD_PATH, { done: '1' }))
}
