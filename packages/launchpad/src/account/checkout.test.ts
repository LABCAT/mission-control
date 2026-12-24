import { describe, expect, it, vi } from 'vitest'

import { CHECKOUT_NOTICES, formatMoney, previewCheckout, submitCheckout, type CheckoutClient } from './checkout'

const client = (response: { body?: unknown; status?: number } | 'throw'): CheckoutClient => ({
  cmsUrl: 'https://cms.example/',
  fetch: (async () => {
    if (response === 'throw') throw new Error('offline')

    return Response.json(response.body ?? {}, { status: response.status ?? 200 })
  }) as typeof fetch,
  siteKey: 'sk_test',
  tenantSlug: 'vwok',
})

const request = { jobId: '31', planId: '7' }

describe('checkout client @S-043', () => {
  it('reads a quote into only what the page shows', async () => {
    const result = await previewCheckout(
      client({
        body: {
          needsApproval: true,
          paymentMethod: 'invoice',
          quote: { currency: 'VUV', internal: 'x', lines: [{ amount: 5, included: true, name: 'Plan', secret: 1 }], total: 5 },
        },
      }),
      'jwt',
      request,
    )

    expect(result).toMatchObject({ ok: true, quote: { currency: 'VUV', needsApproval: true, total: 5 } })
    expect(JSON.stringify(result)).not.toMatch(/internal|secret/)
  })

  it('offers the credit balance the buyer may use, even before a credit is chosen @S-099', async () => {
    const quote = { credits: { available: 0, used: 0 }, currency: 'VUV', lines: [], total: 3900 }
    const offered = await previewCheckout(client({ body: { creditBalance: 3, quote } }), 'jwt', request)
    expect(offered).toMatchObject({ ok: true, quote: { credits: { available: 3, used: 0 } } })

    // An owner who switched credits off for this member sends no balance, so none is offered.
    const none = await previewCheckout(client({ body: { creditBalance: 0, quote } }), 'jwt', request)
    expect(none).toMatchObject({ ok: true, quote: { credits: { available: 0 } } })
  })

  it('does not call the CMS for an id that could change the path', async () => {
    const spy = vi.fn()
    const guarded = { ...client({}), fetch: spy as unknown as typeof fetch }

    expect(await previewCheckout(guarded, 'jwt', { jobId: '../x', planId: '7' })).toEqual({ code: 'invalid_request', ok: false })
    expect(await submitCheckout(guarded, 'jwt', { jobId: '1', planId: 'a/b' })).toEqual({ code: 'invalid_request', ok: false })
    expect(spy).not.toHaveBeenCalled()
  })

  it('names the CMS’s refusal before the status, and falls back on the status', async () => {
    expect(await previewCheckout(client({ body: { error: { code: 'coupon_invalid' } }, status: 400 }), 't', request)).toEqual({
      code: 'coupon_invalid',
      ok: false,
    })
    expect(await previewCheckout(client({ status: 401 }), 't', request)).toEqual({ code: 'not_authenticated', ok: false })
    expect(await previewCheckout(client({ status: 429 }), 't', request)).toEqual({ code: 'rate_limited', ok: false })
    expect(await previewCheckout(client({ status: 404 }), 't', request)).toEqual({ code: 'not_found', ok: false })
    expect(await previewCheckout(client({ status: 500 }), 't', request)).toEqual({ code: 'unavailable', ok: false })
    expect(await previewCheckout(client('throw'), 't', request)).toEqual({ code: 'unavailable', ok: false })
    // A code the client does not know is not trusted: it is just unavailable.
    expect(await previewCheckout(client({ body: { error: { code: '<script>' } }, status: 500 }), 't', request)).toEqual({
      code: 'unavailable',
      ok: false,
    })
  })

  it('treats an answer with no order as a failure, so nothing is shown as paid', async () => {
    expect(await submitCheckout(client({ body: {}, status: 201 }), 't', request)).toEqual({ code: 'unavailable', ok: false })
  })

  it('reads a created order and a repeat of one', async () => {
    const created = await submitCheckout(
      client({ body: { created: true, order: { currency: 'VUV', id: 9, status: 'invoiced', total: 100 } }, status: 201 }),
      't',
      request,
    )
    expect(created).toMatchObject({ ok: true, outcome: { created: true, order: { id: 9, total: 100 }, waitingForPurchase: false } })

    const repeat = await submitCheckout(client({ body: { created: false, order: { id: 9 } }, status: 200 }), 't', request)
    expect(repeat).toMatchObject({ ok: true, outcome: { created: false } })
  })

  it('formats whole-unit and two-decimal currencies from minor units', () => {
    expect(formatMoney(11_200, 'VUV')).toMatch(/11,200/)
    expect(formatMoney(1_050, 'USD')).toMatch(/10\.50/)
    expect(formatMoney(5, 'NOT-A-CODE')).toBe('5 NOT-A-CODE')
  })

  it('has a message for every failure the CMS can name', () => {
    for (const code of ['already_checked_out', 'coupon_invalid', 'insufficient_credits', 'job_not_checkoutable', 'unavailable']) {
      expect(CHECKOUT_NOTICES[code]).toBeTruthy()
    }
  })
})
