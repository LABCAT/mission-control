import { afterEach, describe, expect, it, vi } from 'vitest'

import { JOB_ACTION_NOTICES } from '@mission-control/launchpad/account'

import { checkoutUrl, handleCheckoutSubmit, loadCheckoutPage, type CheckoutEnv } from './checkout-handlers'

const env: CheckoutEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'
const COOKIE = { cookie: 'mc_session=jwt.a.b' }

afterEach(() => vi.unstubAllGlobals())

type Reply = { body?: unknown; status?: number }

/** One reply per CMS call, in order; the last one repeats. */
const mockCMS = (...replies: Reply[]) => {
  let index = 0
  const spy = vi.fn(async (..._args: unknown[]) => {
    const reply = replies[Math.min(index++, replies.length - 1)]!

    return Response.json(reply.body ?? {}, { status: reply.status ?? 200 })
  })
  vi.stubGlobal('fetch', spy)

  return spy
}

const sent = (spy: ReturnType<typeof mockCMS>, call = 0) => JSON.parse((spy.mock.calls[call]![1] as RequestInit).body as string)

const QUOTE = {
  needsApproval: false,
  paymentMethod: 'invoice',
  quote: {
    credits: { available: 2, used: 0 },
    currency: 'VUV',
    discount: 0,
    lines: [{ amount: 10_000, included: false, name: 'Standard listing' }],
    plan: { durationDays: 30, name: 'Standard' },
    subtotal: 10_000,
    tax: { label: 'VAT', tax: 1_200 },
    total: 11_200,
  },
}

const get = (query: string, headers: Record<string, string> = COOKIE) =>
  new Request(`${ORIGIN}/account/checkout?${query}`, { headers })

const post = (fields: Record<string, string>, headers: Record<string, string> = { ...COOKIE, origin: ORIGIN }) =>
  new Request(`${ORIGIN}/account/checkout/submit`, { body: new URLSearchParams(fields), headers, method: 'POST' })

describe('checkout page @S-043', () => {
  it('asks the CMS to price the job and plan, never sending an amount', async () => {
    const spy = mockCMS({ body: QUOTE })
    const page = await loadCheckoutPage(get('job=31&plan=7&coupon=WELCOME&closeDate=2027-01-15&credit=1'), env)

    expect(page).toMatchObject({ error: null, jobId: '31', kind: 'ready', planId: '7' })
    if (page.kind !== 'ready') throw new Error('expected a priced page')
    expect(page.quote).toMatchObject({ currency: 'VUV', needsApproval: false, plan: { name: 'Standard' }, tax: 1_200, total: 11_200 })

    const [url, init] = spy.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/account/checkout/quote')
    expect(init.headers).toMatchObject({ authorization: 'Bearer jwt.a.b', 'x-site-key': 'sk_test' })
    expect(sent(spy)).toEqual({ closeDate: '2027-01-15', couponCode: 'WELCOME', jobId: '31', planId: '7', useCredit: true })
  })

  it('sends a visitor with no session to sign-in and back to this page', async () => {
    const spy = mockCMS({ body: QUOTE })
    const page = await loadCheckoutPage(get('job=31&plan=7', {}), env)

    expect(page).toMatchObject({ kind: 'redirect', location: '/account/sign-in?returnTo=%2Faccount%2Fcheckout%3Fjob%3D31%26plan%3D7' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('clears a session the CMS no longer accepts', async () => {
    mockCMS({ body: { error: { code: 'not_authenticated' } }, status: 401 })
    const page = await loadCheckoutPage(get('job=31&plan=7'), env)

    expect(page.kind).toBe('redirect')
    if (page.kind === 'redirect') expect(page.cookies.join('\n')).toMatch(/mc_session=; HttpOnly; Max-Age=0/)
  })

  it('shows the price without a coupon the CMS refused, and says why', async () => {
    const spy = mockCMS({ body: { error: { code: 'coupon_invalid' } }, status: 400 }, { body: QUOTE })
    const page = await loadCheckoutPage(get('job=31&plan=7&coupon=NOPE'), env)

    expect(page).toMatchObject({ choices: { coupon: '' }, error: 'coupon_invalid', kind: 'ready' })
    expect(sent(spy, 1).couponCode).toBeNull()
  })

  it('shows the price without a close date the plan cannot have', async () => {
    mockCMS({ body: { error: { code: 'close_date_invalid' } }, status: 400 }, { body: QUOTE })
    const page = await loadCheckoutPage(get('job=31&plan=7&closeDate=2099-01-01'), env)

    expect(page).toMatchObject({ choices: { closeDate: '' }, error: 'close_date_invalid', kind: 'ready' })
  })

  it('keeps the form but no price when the job cannot be paid for', async () => {
    mockCMS({ body: { error: { code: 'job_not_checkoutable' } }, status: 409 })

    expect(await loadCheckoutPage(get('job=31&plan=7'), env)).toMatchObject({
      error: 'job_not_checkoutable',
      kind: 'ready',
      quote: null,
    })
  })

  it('says nothing is there for an address with no job or a hostile id, without calling the CMS', async () => {
    const spy = mockCMS({ body: QUOTE })

    for (const query of ['', 'job=31', 'job=../x&plan=7', 'job=31&plan=7%2F..']) {
      expect(await loadCheckoutPage(get(query), env)).toEqual({ kind: 'invalid' })
    }
    expect(spy).not.toHaveBeenCalled()
  })

  it('prints only errors it has text for, and drops a date it cannot read', async () => {
    mockCMS({ body: QUOTE })
    const page = await loadCheckoutPage(get('job=31&plan=7&error=<script>&closeDate=tomorrow'), env)

    expect(page).toMatchObject({ choices: { closeDate: '' }, error: null })
  })

  it('is unavailable without the CMS address or site key', async () => {
    expect(await loadCheckoutPage(get('job=31&plan=7'), {})).toEqual({ kind: 'unavailable' })
  })

  it('builds an address that carries only the choices made', () => {
    expect(checkoutUrl({ job: '31', plan: '7' })).toBe('/account/checkout?job=31&plan=7')
    expect(checkoutUrl({ closeDate: '2027-01-15', coupon: 'A B', credit: true, error: 'coupon_invalid', job: '31', plan: '7' })).toBe(
      '/account/checkout?job=31&plan=7&coupon=A+B&closeDate=2027-01-15&credit=1&error=coupon_invalid',
    )
  })
})

describe('checkout submit @S-043', () => {
  const fields = { closeDate: '2027-01-15', coupon: 'WELCOME', credit: 'on', intent: 'pay', job: '31', plan: '7' }

  it('checks the job out and goes to the dashboard with a notice', async () => {
    const spy = mockCMS({
      body: { created: true, order: { currency: 'VUV', id: 5, status: 'invoiced', total: 11_200 }, waitingForPurchase: false },
      status: 201,
    })
    const response = await handleCheckoutSubmit(post(fields), env)

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account?notice=checkout')
    expect(String(spy.mock.calls[0]![0])).toBe('https://cms.example/api/tenants/vwok/account/checkout')
    expect(sent(spy)).toEqual({ closeDate: '2027-01-15', couponCode: 'WELCOME', jobId: '31', planId: '7', useCredit: true })
  })

  it('tells a member whose order waits for the owner', async () => {
    mockCMS({ body: { order: { id: 5, status: 'waiting_for_purchase' }, waitingForPurchase: true }, status: 201 })

    expect((await handleCheckoutSubmit(post(fields), env)).headers.get('location')).toBe('/account?notice=checkout_waiting')
  })

  it('tells the employer a job waiting for approval is not live yet, and one that went live that it is placed @S-041', async () => {
    mockCMS({
      body: { created: true, job: { id: 31, status: 'pending' }, order: { id: 5, status: 'invoiced' }, waitingForPurchase: false },
      status: 201,
    })
    expect((await handleCheckoutSubmit(post(fields), env)).headers.get('location')).toBe('/account?notice=checkout_pending')
    expect(JOB_ACTION_NOTICES.checkout_pending).toMatch(/not live yet/)

    mockCMS({
      body: { created: true, job: { id: 31, status: 'published' }, order: { id: 5, status: 'invoiced' }, waitingForPurchase: false },
      status: 201,
    })
    expect((await handleCheckoutSubmit(post(fields), env)).headers.get('location')).toBe('/account?notice=checkout')
  })

  it('treats a repeat of an earlier checkout as done, not as a second charge', async () => {
    mockCMS({ body: { created: false, order: { id: 5, status: 'invoiced' }, waitingForPurchase: false }, status: 200 })

    expect((await handleCheckoutSubmit(post(fields), env)).headers.get('location')).toBe('/account?notice=checkout')
  })

  it('goes back to the page with the choices and the CMS’s reason when it refuses', async () => {
    mockCMS({ body: { error: { code: 'insufficient_credits', message: '<b>x</b>' } }, status: 402 })
    const response = await handleCheckoutSubmit(post(fields), env)

    expect(response.headers.get('location')).toBe(
      '/account/checkout?job=31&plan=7&coupon=WELCOME&closeDate=2027-01-15&credit=1&error=insufficient_credits',
    )
  })

  it('only re-prices when asked to update, and charges nothing', async () => {
    const spy = mockCMS({ status: 201 })
    const response = await handleCheckoutSubmit(post({ ...fields, intent: 'quote', coupon: 'NEW' }), env)

    expect(response.headers.get('location')).toBe('/account/checkout?job=31&plan=7&coupon=NEW&closeDate=2027-01-15&credit=1')
    expect(spy).not.toHaveBeenCalled()
  })

  it('does not post a price: whatever extra fields arrive, the CMS gets ids, a code and a date', async () => {
    const spy = mockCMS({ body: { order: { id: 1 } }, status: 201 })
    await handleCheckoutSubmit(post({ ...fields, total: '1', price: '1' }), env)

    expect(Object.keys(sent(spy)).toSorted()).toEqual(['closeDate', 'couponCode', 'jobId', 'planId', 'useCredit'])
  })

  it('sends a visitor with no session to sign-in and back to the checkout', async () => {
    const spy = mockCMS({ status: 201 })
    const response = await handleCheckoutSubmit(post(fields, { origin: ORIGIN }), env)

    expect(response.headers.get('location')).toMatch(/^\/account\/sign-in\?returnTo=%2Faccount%2Fcheckout/)
    expect(spy).not.toHaveBeenCalled()
  })

  it('clears a session the CMS no longer accepts', async () => {
    mockCMS({ status: 401 })
    const response = await handleCheckoutSubmit(post(fields), env)

    expect(response.headers.get('location')).toMatch(/^\/account\/sign-in\?returnTo=/)
    expect(response.headers.getSetCookie().join('\n')).toMatch(/mc_session=; HttpOnly; Max-Age=0/)
  })

  it('refuses another site, a missing configuration and a hostile id without calling the CMS', async () => {
    const spy = mockCMS({ status: 201 })

    expect((await handleCheckoutSubmit(post(fields, { ...COOKIE, origin: 'https://evil.example' }), env)).status).toBe(403)
    expect((await handleCheckoutSubmit(post(fields), {})).status).toBe(503)
    expect((await handleCheckoutSubmit(post({ ...fields, job: '../x' }), env)).headers.get('location')).toBe(
      '/account?notice=invalid_request',
    )
    expect(spy).not.toHaveBeenCalled()
  })
})
