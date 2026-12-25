import type { ViewAsClient } from '../view-as'

/**
 * Checkout on the employer dashboard (PJ-82, stories S-043 and the pay step of S-026). The CMS
 * (PJ-31) prices and charges: the request carries ids, a coupon code and a date, never an
 * amount, and what comes back here is only turned into something a page can show.
 */

/** A job or plan id is a number or a short token; anything else never reaches the CMS. */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export type CheckoutRequest = {
  closeDate?: null | string
  couponCode?: null | string
  jobId: string
  planId: string
  useCredit?: boolean
}

export type CheckoutFailure =
  | 'already_checked_out'
  | 'close_date_invalid'
  | 'coupon_invalid'
  | 'coupon_unavailable'
  | 'forbidden'
  | 'insufficient_credits'
  | 'invalid_request'
  | 'job_not_checkoutable'
  | 'not_authenticated'
  | 'not_found'
  | 'payment_failed'
  | 'pricing_error'
  | 'rate_limited'
  | 'unavailable'
  | 'view_as_blocked'

const KNOWN_FAILURES: readonly string[] = [
  'already_checked_out',
  'close_date_invalid',
  'coupon_invalid',
  'coupon_unavailable',
  'forbidden',
  'insufficient_credits',
  'invalid_request',
  'job_not_checkoutable',
  'not_found',
  'payment_failed',
  'pricing_error',
  'view_as_blocked',
]

export type CheckoutLine = { amount: number; included: boolean; name: string }

export type CheckoutQuote = {
  credits: { available: number; used: number }
  currency: string
  discount: number
  lines: CheckoutLine[]
  needsApproval: boolean
  paymentMethod: string
  plan: { durationDays: number; name: string }
  subtotal: number
  tax: number
  taxLabel: null | string
  total: number
}

export type CheckoutOutcome = {
  created: boolean
  /** The job's status after checkout: `pending` when it waits for approval or payment before going live. */
  jobStatus: null | string
  order: { currency: string; id: number | string; reference: null | string; status: string; total: number }
  waitingForPurchase: boolean
}

export type CheckoutClient = Pick<ViewAsClient, 'cmsUrl' | 'fetch' | 'siteKey' | 'tenantSlug'>

type CmsResult = { body: null | Record<string, any>; status: number }

const call = async (
  client: CheckoutClient,
  token: string,
  action: 'checkout' | 'checkout/plans' | 'checkout/quote',
  request: Pick<CheckoutRequest, 'jobId'> & Partial<CheckoutRequest>,
): Promise<CmsResult> => {
  const response = await (client.fetch ?? fetch)(
    `${client.cmsUrl.replace(/\/$/, '')}/api/tenants/${encodeURIComponent(client.tenantSlug)}/account/${action}`,
    {
      body: JSON.stringify({
        closeDate: request.closeDate || null,
        couponCode: request.couponCode || null,
        jobId: request.jobId,
        planId: request.planId ?? null,
        useCredit: request.useCredit === true,
      }),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-site-key': client.siteKey },
      method: 'POST',
    },
  )

  return { body: (await response.json().catch(() => null)) as CmsResult['body'], status: response.status }
}

const failureOf = ({ body, status }: CmsResult): CheckoutFailure => {
  // The CMS names its own refusals; the status only decides when it did not.
  const code = body?.error?.code
  if (typeof code === 'string' && KNOWN_FAILURES.includes(code)) return code as CheckoutFailure
  if (status === 401) return 'not_authenticated'
  if (status === 429) return 'rate_limited'
  if (status === 404) return 'not_found'
  if (status === 403) return 'forbidden'

  return status === 400 ? 'invalid_request' : 'unavailable'
}

const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

export type CheckoutQuoteResult = { ok: true; quote: CheckoutQuote } | { code: CheckoutFailure; ok: false }

/** What checkout would charge, and how. Writes nothing. */
export const previewCheckout = async (
  client: CheckoutClient,
  token: string,
  request: CheckoutRequest,
): Promise<CheckoutQuoteResult> => {
  if (!SAFE_ID.test(request.jobId) || !SAFE_ID.test(request.planId)) return { code: 'invalid_request', ok: false }

  let result: CmsResult
  try {
    result = await call(client, token, 'checkout/quote', request)
  } catch {
    return { code: 'unavailable', ok: false }
  }

  const quote = result.body?.quote
  if (result.status !== 200 || !quote || typeof quote !== 'object') return { code: failureOf(result), ok: false }

  return {
    ok: true,
    quote: {
      // The balance the buyer may use, even when this quote does not use one yet, so the page can offer it.
      credits: {
        available: Math.max(number(quote.credits?.available), number(result.body?.creditBalance)),
        used: number(quote.credits?.used),
      },
      currency: text(quote.currency),
      discount: number(quote.discount),
      lines: Array.isArray(quote.lines)
        ? quote.lines.map((line: Record<string, any>) => ({
            amount: number(line.amount),
            included: line.included === true,
            name: text(line.name),
          }))
        : [],
      needsApproval: result.body?.needsApproval === true,
      paymentMethod: text(result.body?.paymentMethod),
      plan: { durationDays: number(quote.plan?.durationDays), name: text(quote.plan?.name) },
      subtotal: number(quote.subtotal),
      tax: number(quote.tax?.tax),
      taxLabel: typeof quote.tax?.label === 'string' ? quote.tax.label : null,
      total: number(quote.total),
    },
  }
}

export type CheckoutSubmitResult = { ok: true; outcome: CheckoutOutcome } | { code: CheckoutFailure; ok: false }

/** Check the job out. The CMS prices it again, so a stale page cannot change what is charged. */
export const submitCheckout = async (
  client: CheckoutClient,
  token: string,
  request: CheckoutRequest,
): Promise<CheckoutSubmitResult> => {
  if (!SAFE_ID.test(request.jobId) || !SAFE_ID.test(request.planId)) return { code: 'invalid_request', ok: false }

  let result: CmsResult
  try {
    result = await call(client, token, 'checkout', request)
  } catch {
    return { code: 'unavailable', ok: false }
  }

  const order = result.body?.order
  if ((result.status !== 200 && result.status !== 201) || !order || typeof order !== 'object') {
    return { code: failureOf(result), ok: false }
  }

  return {
    ok: true,
    outcome: {
      created: result.body?.created !== false,
      jobStatus: typeof result.body?.job?.status === 'string' ? result.body.job.status : null,
      order: {
        currency: text(order.currency),
        id: order.id,
        reference: typeof order.reference === 'string' ? order.reference : null,
        status: text(order.status),
        total: number(order.total),
      },
      waitingForPurchase: result.body?.waitingForPurchase === true,
    },
  }
}

/** Minor units of a currency as the visitor reads them, with the currency's own decimals (Vatu has none). */
export const formatMoney = (minor: number, currency: string): string => {
  let formatter: Intl.NumberFormat
  try {
    formatter = new Intl.NumberFormat('en', { currency, style: 'currency' })
  } catch {
    // An unknown currency code: show the number and the code, never throw on a page.
    return `${minor} ${currency}`.trim()
  }
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2

  return formatter.format(minor / 10 ** digits)
}

/** What the checkout page says after a refusal: one place, so the page and the tests agree. */
export const CHECKOUT_NOTICES: Record<string, string> = {
  already_checked_out: 'This job has already been paid for or is waiting for payment.',
  close_date_invalid: 'Choose a close date after today and within the plan’s length.',
  coupon_invalid: 'That coupon code is not valid.',
  coupon_unavailable: 'That coupon cannot be used right now.',
  forbidden: 'You cannot pay for this job. Ask the owner of your organisation.',
  insufficient_credits: 'You do not have enough job credits for this.',
  invalid_request: 'That request was not valid.',
  job_not_checkoutable: 'This job cannot be paid for from its current status.',
  not_found: 'We could not find that job or plan.',
  payment_failed: 'The payment did not go through. Nothing was charged. Try again.',
  pricing_error: 'This plan cannot be bought for this job.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  unavailable: 'Something went wrong. Try again in a few minutes.',
  view_as_blocked: 'Jobs cannot be paid for while viewing as a user.',
}

export type EligiblePlan = { currency: string; description: string; durationDays: number; id: number | string; name: string; price: number }

export type EligiblePlansResult = { ok: true; plans: EligiblePlan[] } | { code: CheckoutFailure; ok: false }

/**
 * The plans this job may buy (S-036). The CMS applies the plan's category, type and volunteer
 * rules, the same ones checkout enforces, so the page never lists a plan checkout would refuse.
 */
export const loadEligiblePlans = async (client: CheckoutClient, token: string, jobId: string): Promise<EligiblePlansResult> => {
  if (!SAFE_ID.test(jobId)) return { code: 'invalid_request', ok: false }

  let result: CmsResult
  try {
    result = await call(client, token, 'checkout/plans', { jobId })
  } catch {
    return { code: 'unavailable', ok: false }
  }

  const plans = result.body?.plans
  if (result.status !== 200 || !Array.isArray(plans)) return { code: failureOf(result), ok: false }

  return {
    ok: true,
    plans: plans.flatMap((plan: Record<string, any>) =>
      (typeof plan.id === 'number' || typeof plan.id === 'string') && typeof plan.name === 'string' && plan.name
        ? [{ currency: text(plan.currency), description: text(plan.description), durationDays: number(plan.durationDays), id: plan.id, name: plan.name, price: number(plan.price) }]
        : [],
    ),
  }
}
