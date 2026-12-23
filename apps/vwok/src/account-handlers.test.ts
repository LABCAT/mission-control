import { afterEach, describe, expect, it, vi } from 'vitest'

import { SITE_COLLECTIONS } from './site'
import { handleJobAction, noticeText, type AccountEnv } from './account-handlers'

const env: AccountEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'

afterEach(() => vi.unstubAllGlobals())

const mockCMS = (response: { body?: unknown; status?: number }) => {
  const spy = vi.fn(async (..._args: unknown[]) => Response.json(response.body ?? {}, { status: response.status ?? 200 }))
  vi.stubGlobal('fetch', spy)

  return spy
}

const post = (headers: Record<string, string> = { cookie: 'mc_session=tok', origin: ORIGIN }) =>
  new Request(`${ORIGIN}/account/jobs/12/end-early`, { headers, method: 'POST' })

describe('dashboard job actions @S-044 @S-043', () => {
  it('forwards the session to the CMS and returns to the dashboard with a notice key', async () => {
    const spy = mockCMS({ body: { changed: true } })
    const response = await handleJobAction(post(), env, '12', 'end-early')

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account?notice=end-early')
    expect(spy.mock.calls[0]![0]).toBe(`https://cms.example/api/${SITE_COLLECTIONS.jobs}/12/end-early`)
    expect((spy.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer tok' })
  })

  it('refuses a post from another site before calling the CMS', async () => {
    const spy = mockCMS({})
    const response = await handleJobAction(post({ cookie: 'mc_session=tok', origin: 'https://evil.example' }), env, '12', 'cancel')

    expect(response.status).toBe(403)
    expect(spy).not.toHaveBeenCalled()
  })

  it('does not accept an action the CMS has no endpoint for', async () => {
    const spy = mockCMS({})
    const response = await handleJobAction(post(), env, '12', 'approve')

    expect(response.status).toBe(404)
    expect(spy).not.toHaveBeenCalled()
  })

  it('relists to the checkout page for the new draft and its plan @S-043', async () => {
    const spy = mockCMS({ body: { changed: true, checkoutInput: { jobId: 31, planId: 7 }, checkoutUrl: '/api/x' } })
    const response = await handleJobAction(post(), env, '12', 'relist')

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account/checkout?job=31&plan=7')
    expect(String(spy.mock.calls[0]![0])).toMatch(/\/12\/relist$/)
  })

  it('falls back to the dashboard notice when the CMS names no draft to pay for', async () => {
    mockCMS({ body: { changed: true } })

    expect((await handleJobAction(post(), env, '12', 'relist')).headers.get('location')).toBe('/account?notice=relist')
  })

  it('shows a view-as refusal as a known notice and keeps the session', async () => {
    mockCMS({ body: { error: { code: 'view_as_blocked', message: 'x' } }, status: 403 })
    const response = await handleJobAction(post(), env, '12', 'cancel')

    expect(response.headers.get('location')).toBe('/account?notice=view_as_blocked')
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('sends a visitor with no session to sign-in and back to the dashboard', async () => {
    const spy = mockCMS({})
    const response = await handleJobAction(post({ origin: ORIGIN }), env, '12', 'cancel')

    expect(response.headers.get('location')).toBe('/account/sign-in?returnTo=%2Faccount')
    expect(spy).not.toHaveBeenCalled()
  })

  it('clears a session the CMS no longer accepts', async () => {
    mockCMS({ status: 401 })
    const response = await handleJobAction(post(), env, '12', 'cancel')

    expect(response.headers.get('location')).toBe('/account/sign-in?returnTo=%2Faccount')
    expect(response.headers.getSetCookie().join('\n')).toMatch(/mc_session=; HttpOnly; Max-Age=0/)
  })

  it("shows the CMS's refusal as a known notice, not its text", async () => {
    mockCMS({ body: { error: { code: 'invalid_status', message: '<script>' } }, status: 409 })
    const response = await handleJobAction(post(), env, '12', 'end-early')

    expect(response.headers.get('location')).toBe('/account?notice=invalid_status')
  })

  it('says it is not configured without the CMS address or site key', async () => {
    expect((await handleJobAction(post(), {}, '12', 'cancel')).status).toBe(503)
  })

  it('prints only notices it has text for', () => {
    expect(noticeText('relist')).toMatch(/draft/)
    expect(noticeText('constructor')).toBeNull()
    expect(noticeText('<b>hi</b>')).toBeNull()
    expect(noticeText(null)).toBeNull()
  })
})
