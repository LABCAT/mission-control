import {
  CHECKOUT_NOTICES,
  previewCheckout,
  SAFE_ID,
  submitCheckout,
  type CheckoutClient,
  type CheckoutFailure,
  type CheckoutQuote,
} from '@mission-control/launchpad/account'
import { ACCOUNT_PATH, clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'

/**
 * Checkout on the employer dashboard (PJ-82; S-043 and paying a draft). The CMS prices and
 * charges (PJ-31); this reads the quote for the page and posts the "pay" form. Plain Request to
 * Response functions with the environment passed in, so they run without a Worker and work with
 * JavaScript off. The Astro page and endpoint in `pages/account/checkout/` are thin wrappers.
 *
 * The page's address names the job and plan by id. Nothing the page sends is a price: the CMS
 * prices again when the form posts.
 */
export type CheckoutEnv = { CMS_URL?: string; SITE_KEY?: string }

export const CHECKOUT_PATH = '/account/checkout'

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }

const clientFor = (env: CheckoutEnv): CheckoutClient | null =>
  env.CMS_URL && env.SITE_KEY && siteTenant.slug
    ? { cmsUrl: env.CMS_URL, siteKey: env.SITE_KEY, tenantSlug: siteTenant.slug }
    : null

const isSecure = (request: Request): boolean => new URL(request.url).protocol === 'https:'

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

/** The checkout page for a job and plan, with the choices made so far. Empty values are left out. */
export const checkoutUrl = (values: {
  closeDate?: string
  coupon?: string
  credit?: boolean
  error?: string
  job: string
  plan: string
}): string => {
  const query = new URLSearchParams({ job: values.job, plan: values.plan })
  if (values.coupon) query.set('coupon', values.coupon)
  if (values.closeDate) query.set('closeDate', values.closeDate)
  if (values.credit) query.set('credit', '1')
  if (values.error) query.set('error', values.error)

  return `${CHECKOUT_PATH}?${query.toString()}`
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** The choices on the page, cleaned: a bad date or an over-long code is dropped, not passed on. */
const choices = (read: (name: string) => string) => ({
  closeDate: DATE.test(read('closeDate')) ? read('closeDate') : '',
  coupon: read('coupon').slice(0, 64),
  credit: read('credit') === '1' || read('credit') === 'on',
})

export type CheckoutPage =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { kind: 'invalid' }
  | { kind: 'unavailable' }
  | {
      choices: ReturnType<typeof choices>
      /** The refusal to show above the form: a known key of `CHECKOUT_NOTICES`. */
      error: null | string
      jobId: string
      kind: 'ready'
      planId: string
      quote: CheckoutQuote | null
    }

/** What `/account/checkout` shows: the priced order, or where to go to sign in. */
export const loadCheckoutPage = async (request: Request, env: CheckoutEnv): Promise<CheckoutPage> => {
  const client = clientFor(env)
  if (!client) return { kind: 'unavailable' }

  const url = new URL(request.url)
  const jobId = url.searchParams.get('job') ?? ''
  const planId = url.searchParams.get('plan') ?? ''
  if (!SAFE_ID.test(jobId) || !SAFE_ID.test(planId)) return { kind: 'invalid' }

  const chosen = choices((name) => url.searchParams.get(name)?.trim() ?? '')
  const back = checkoutUrl({ ...chosen, job: jobId, plan: planId })
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(back) }

  const asked = url.searchParams.get('error')
  let error = asked && Object.hasOwn(CHECKOUT_NOTICES, asked) ? asked : null
  const price = (coupon: string) =>
    previewCheckout(client, token, {
      closeDate: chosen.closeDate,
      couponCode: coupon,
      jobId,
      planId,
      useCredit: chosen.credit,
    })

  let result = await price(chosen.coupon)
  // A coupon that does not work should not hide the price: show it without, and say why.
  if (!result.ok && (result.code === 'coupon_invalid' || result.code === 'coupon_unavailable') && chosen.coupon) {
    error = result.code
    chosen.coupon = ''
    result = await price('')
  }
  // The same for a close date the plan cannot have.
  if (!result.ok && result.code === 'close_date_invalid' && chosen.closeDate) {
    error = result.code
    chosen.closeDate = ''
    result = await price(chosen.coupon)
  }

  if (!result.ok && result.code === 'not_authenticated') {
    return { cookies: clearSignInCookies({ secure: isSecure(request) }), kind: 'redirect', location: signInUrl(back) }
  }
  if (!result.ok) error = result.code

  return { choices: chosen, error, jobId, kind: 'ready', planId, quote: result.ok ? result.quote : null }
}

/** The posts behind the page: "Update price" goes back to the page, "Pay" checks the job out. */
export const handleCheckoutSubmit = async (request: Request, env: CheckoutEnv): Promise<Response> => {
  if (!isSameOriginPost(request)) return refused(403, 'This request is not allowed.')

  const client = clientFor(env)
  if (!client) return refused(503, 'The account area is not configured.')

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return refused(400, 'This request is not valid.')
  }
  const read = (name: string): string => {
    const value = form.get(name)

    return typeof value === 'string' ? value.trim() : ''
  }

  const jobId = read('job')
  const planId = read('plan')
  if (!SAFE_ID.test(jobId) || !SAFE_ID.test(planId)) return redirect(`${ACCOUNT_PATH}?notice=invalid_request`)

  const chosen = choices(read)
  const back = (error?: string) => redirect(checkoutUrl({ ...chosen, error, job: jobId, plan: planId }))
  if (read('intent') === 'quote') return back()

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return redirect(signInUrl(checkoutUrl({ ...chosen, job: jobId, plan: planId })))

  const result = await submitCheckout(client, token, {
    closeDate: chosen.closeDate,
    couponCode: chosen.coupon,
    jobId,
    planId,
    useCredit: chosen.credit,
  })

  if (result.ok) {
    // A job that is not live yet says so (S-041): the employer is not left thinking it is published.
    const notice = result.outcome.waitingForPurchase
      ? 'checkout_waiting'
      : result.outcome.jobStatus === 'pending'
        ? 'checkout_pending'
        : 'checkout'

    return redirect(`${ACCOUNT_PATH}?notice=${notice}`)
  }
  if (result.code === 'not_authenticated') {
    return redirect(signInUrl(checkoutUrl({ ...chosen, job: jobId, plan: planId })), clearSignInCookies({ secure: isSecure(request) }))
  }

  return back(result.code satisfies CheckoutFailure)
}
