import { afterEach, describe, expect, it, vi } from 'vitest'

import { accountJobPath, accountOrderPath, historyEntryLinks } from '@mission-control/launchpad/account'

import { loadAccountOrderPage } from './account-orders'

const env = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'
const get = (headers: Record<string, string> = { cookie: 'mc_session=jwt.a.b' }) =>
  new Request(`${ORIGIN}/account/orders/5`, { headers })

afterEach(() => vi.unstubAllGlobals())

const mockCMS = (response: { body?: unknown; status?: number } | Error) => {
  const spy = vi.fn(async (..._args: unknown[]) => {
    if (response instanceof Error) throw response

    return Response.json(response.body ?? {}, { status: response.status ?? 200 })
  })
  vi.stubGlobal('fetch', spy)

  return spy
}

const ORDER = {
  couponCode: null, createdAt: '2026-12-01T00:00:00.000Z', currency: 'VUV', discount: 0, id: 5,
  jobs: [{ id: 12, status: 'published', title: 'Chef' }], paymentMethod: 'invoice', status: 'invoiced', subtotal: 3900, tax: 0, total: 3900,
}

describe('history links to the order and job @S-069', () => {
  it('builds the paths the history rows link to', () => {
    expect(accountOrderPath(5)).toBe('/account/orders/5')
    expect(accountJobPath(12)).toBe('/account/jobs/12/preview')
    expect(accountOrderPath('a/b')).toBe('/account/orders/a%2Fb')
  })

  it('gives each history row a link to its order and its job', () => {
    expect(historyEntryLinks({ job: { id: 12, status: 'published', title: 'Chef' }, order: { currency: 'VUV', id: 5, status: 'invoiced', total: 3900 } })).toEqual([
      { href: '/account/orders/5', label: 'Order 5' },
      { href: '/account/jobs/12/preview', label: 'Chef' },
    ])
    expect(historyEntryLinks({ job: { id: 7, status: null, title: null }, order: null })).toEqual([{ href: '/account/jobs/7/preview', label: 'Job 7' }])
    expect(historyEntryLinks({ job: null, order: null })).toEqual([])
  })

  it('reads the order from the tenant account path with the session and the site key', async () => {
    const spy = mockCMS({ body: { order: ORDER } })
    const page = await loadAccountOrderPage(get(), env, '5')

    expect(page).toEqual({ kind: 'ready', order: ORDER })
    expect(String(spy.mock.calls[0]![0])).toMatch(/\/api\/tenants\/[^/]+\/account\/orders\/5$/)
    expect((spy.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer jwt.a.b', 'x-site-key': 'sk_test' })
  })

  it('sends a signed-out visitor to sign in and back, and clears a session the CMS refuses', async () => {
    const spy = mockCMS({ body: { order: ORDER } })
    const out = await loadAccountOrderPage(get({}), env, '5')
    expect(out.kind === 'redirect' && out.location).toContain(encodeURIComponent('/account/orders/5'))
    expect(spy).not.toHaveBeenCalled()

    mockCMS({ body: { error: { code: 'not_authenticated' } }, status: 401 })
    const expired = await loadAccountOrderPage(get(), env, '5')
    expect(expired.kind === 'redirect' && expired.cookies.length).toBeGreaterThan(0)
  })

  it('hides another organisation’s order and a malformed id, and is unavailable when the CMS is down', async () => {
    mockCMS({ body: { error: { code: 'not_found' } }, status: 404 })
    expect((await loadAccountOrderPage(get(), env, '99')).kind).toBe('not-found')
    expect((await loadAccountOrderPage(get(), env, '../x')).kind).toBe('not-found')

    mockCMS({ status: 500 })
    expect((await loadAccountOrderPage(get(), env, '5')).kind).toBe('unavailable')
    mockCMS(new Error('down'))
    expect((await loadAccountOrderPage(get(), env, '5')).kind).toBe('unavailable')
    expect((await loadAccountOrderPage(get(), {}, '5')).kind).toBe('unavailable')
  })
})
