/**
 * The site's side of public form submissions (PJ-139): the contact form on /contact, and any
 * other Form block an editor adds.
 *
 * The browser posts the form here without JavaScript. This Worker forwards it to the CMS with
 * the site key (so the tenant is never taken from the visitor) and the visitor's IP (so the CMS
 * rate limits the visitor, not the Worker). The CMS checks the honeypot and Turnstile, validates
 * the answers against the form, stores the submission and sends the one notification email.
 * This module only translates between the two and sends the visitor back to the page they came
 * from with a result in the query string: a redirect after POST, so reloading never resubmits.
 */

import { END_USER_IP_HEADER, SITE_KEY_HEADER } from '@mission-control/launchpad/alerts'

import { siteTenant } from './brand'

/** Where the Form block posts. */
export const FORM_SUBMIT_ROUTE = '/forms/submit'

/** The hidden bot trap the Form block renders; a person never fills it. */
export const HONEYPOT_FIELD = 'rp-website'
export const TURNSTILE_FIELD = 'cf-turnstile-response'
/** Hidden field naming the page to return to. */
export const RETURN_FIELD = '_return'

const FALLBACK_RETURN = '/contact'

/** A post larger than this is refused before it is read (PJ-144); the CMS caps it again. */
export const FORM_POST_MAX_BYTES = 120_000

/** Keys the route reads itself; every other field is an answer to the form. */
const RESERVED = new Set(['form', HONEYPOT_FIELD, TURNSTILE_FIELD, RETURN_FIELD])

export type FormsEnv = { CMS_URL?: string; SITE_KEY?: string }

export type FormFailure = 'invalid' | 'rate-limited' | 'unavailable' | 'verification'

/**
 * A same-site path to return to. Anything else (another origin, a protocol-relative URL, a
 * backslash trick) falls back to the contact page, so the route is never an open redirect. The
 * query string is dropped: the result replaces it.
 */
export const safeReturnPath = (value: unknown): string => {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) {
    return FALLBACK_RETURN
  }
  if (value.includes('\\') || [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) {
    return FALLBACK_RETURN
  }

  try {
    const url = new URL(value, 'https://site.invalid')
    return url.origin === 'https://site.invalid' ? url.pathname : FALLBACK_RETURN
  } catch {
    return FALLBACK_RETURN
  }
}

/**
 * `detail` says what the CMS answered (`500-server_error`, `network`) so a monitor or a test
 * failure can tell causes apart. The page ignores it: visitors only ever read the fixed wording.
 */
const redirect = (path: string, result: 'sent' | FormFailure, detail?: string): Response =>
  new Response(null, {
    headers: {
      'cache-control': 'no-store',
      location: `${path}?form=${
        result === 'sent' ? 'sent' : `error&reason=${result}${detail ? `&detail=${detail}` : ''}`
      }`,
    },
    status: 303,
  })

const detailOf = (status: number, code: string): string =>
  `${status}-${code.replaceAll(/[^a-z_]/g, '').slice(0, 40) || 'none'}`

const failureFor = (status: number, code: string): FormFailure => {
  if (status === 429) return 'rate-limited'
  if (code === 'turnstile_failed') return 'verification'
  if (code === 'invalid_values' || code === 'form_not_found') return 'invalid'
  return 'unavailable'
}

/**
 * Forward one form post to the CMS. Always answers with a redirect back to the page, so a
 * visitor never lands on a blank endpoint, with or without JavaScript.
 */
export const submitForm = async ({
  clientIp,
  doFetch = fetch,
  env,
  request,
}: {
  clientIp?: null | string
  doFetch?: typeof fetch
  env: FormsEnv
  request: Request
}): Promise<Response> => {
  // A declared size past the cap is never parsed. A post with no length (chunked) is read, then
  // the CMS refuses it if it is still too large.
  const declared = Number(request.headers.get('content-length'))
  const oversize = Number.isFinite(declared) && declared > FORM_POST_MAX_BYTES
  const data = oversize ? null : await request.formData().catch(() => null)
  const back = safeReturnPath(data?.get(RETURN_FIELD))

  if (!data) return redirect(back, 'invalid')

  // A bot that fills the trap gets the success page and nothing is sent anywhere.
  const honeypot = data.get(HONEYPOT_FIELD)
  if (typeof honeypot === 'string' && honeypot.trim() !== '') return redirect(back, 'sent')

  const baseUrl = env.CMS_URL?.trim()
  const siteKey = env.SITE_KEY?.trim()
  const slug = siteTenant.slug
  if (!baseUrl || !siteKey || !slug) return redirect(back, 'unavailable', 'unconfigured')

  const values: Record<string, string> = {}
  for (const [key, value] of data) {
    if (!RESERVED.has(key) && typeof value === 'string') values[key] = value
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [SITE_KEY_HEADER]: siteKey,
  }
  if (clientIp) headers[END_USER_IP_HEADER] = clientIp

  try {
    const response = await doFetch(
      `${baseUrl.replace(/\/+$/, '')}/api/tenants/${encodeURIComponent(slug)}/forms/submit`,
      {
        body: JSON.stringify({
          form: data.get('form'),
          [HONEYPOT_FIELD]: '',
          turnstileToken: data.get(TURNSTILE_FIELD) ?? '',
          values,
        }),
        headers,
        method: 'POST',
        signal: AbortSignal.timeout(10_000),
      },
    )
    const parsed = (await response.json().catch(() => null)) as {
      error?: { code?: string }
      ok?: boolean
    } | null

    if (response.ok && parsed?.ok === true) return redirect(back, 'sent')

    const code = parsed?.error?.code ?? ''
    return redirect(back, failureFor(response.status, code), detailOf(response.status, code))
  } catch {
    return redirect(back, 'unavailable', 'network')
  }
}

/** The wording for each failure; the query only picks one of these, it never supplies text. */
export const FAILURE_MESSAGES: Record<FormFailure, string> = {
  invalid: 'Please check the form and try again. Every required field needs an answer.',
  'rate-limited': 'You have sent a lot of messages. Please wait a minute and try again.',
  unavailable: 'We could not send your message just now. Please try again later.',
  verification: 'The verification did not pass. Please reload the page and try again.',
}

export const SENT_MESSAGE = 'Thank you. Your message has been sent.'

/** What the page shows after a redirect back from the route. */
export const formResult = (
  params: Pick<URLSearchParams, 'get'>,
): { error?: string; status?: 'error' | 'sent' } => {
  const result = params.get('form')
  if (result === 'sent') return { status: 'sent' }
  if (result !== 'error') return {}

  const reason = params.get('reason') ?? ''
  const message = Object.hasOwn(FAILURE_MESSAGES, reason)
    ? FAILURE_MESSAGES[reason as FormFailure]
    : FAILURE_MESSAGES.unavailable

  return { error: message, status: 'error' }
}
