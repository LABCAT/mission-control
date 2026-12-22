import { describe, expect, it, vi } from 'vitest'

import { isJobAction, runJobAction, type JobActionClient } from './index'

const client = (response: { body?: unknown; status?: number } | Error, spy = vi.fn()): JobActionClient => ({
  cmsUrl: 'https://cms.example/',
  fetch: (async (...args: unknown[]) => {
    spy(...args)
    if (response instanceof Error) throw response

    return Response.json(response.body ?? {}, { status: response.status ?? 200 })
  }) as typeof fetch,
  siteKey: 'sk_test',
})

describe('job actions on the dashboard @S-044 @S-043', () => {
  it('posts to the jobs collection with the session token and the site key', async () => {
    const spy = vi.fn()
    const result = await runJobAction(client({ body: { changed: true } }, spy), 'tok', '12', 'end-early')

    expect(result).toEqual({ changed: true, checkoutUrl: null, ok: true })
    expect(spy.mock.calls[0]![0]).toBe('https://cms.example/api/jobs/12/end-early')
    expect(spy.mock.calls[0]![1]).toMatchObject({
      headers: { authorization: 'Bearer tok', 'x-site-key': 'sk_test' },
      method: 'POST',
    })
  })

  it('uses the resolved jobs slug', async () => {
    const spy = vi.fn()
    await runJobAction({ ...client({}, spy), jobsSlug: 'vacancies' }, 'tok', '3', 'cancel')

    expect(spy.mock.calls[0]![0]).toBe('https://cms.example/api/vacancies/3/cancel')
  })

  it('returns the checkout URL a relist answers with', async () => {
    const result = await runJobAction(client({ body: { checkoutUrl: '/api/tenants/vwok/account/checkout' } }), 't', '9', 'relist')

    expect(result).toEqual({ changed: true, checkoutUrl: '/api/tenants/vwok/account/checkout', ok: true })
  })

  it('never sends an id that could change the path', async () => {
    const spy = vi.fn()
    const result = await runJobAction(client({}, spy), 'tok', '../users/1', 'cancel')

    expect(result).toEqual({ code: 'invalid_request', ok: false })
    expect(spy).not.toHaveBeenCalled()
  })

  it.each([
    [{ body: { error: { code: 'forbidden' } }, status: 403 }, 'not_authenticated'],
    [{ body: { error: { code: 'end_early_disabled' } }, status: 403 }, 'end_early_disabled'],
    [{ body: { error: { code: 'invalid_status' } }, status: 409 }, 'invalid_status'],
    [{ body: { error: { code: 'view_as_blocked' } }, status: 403 }, 'view_as_blocked'],
    [{ body: { error: { code: 'not_found' } }, status: 404 }, 'not_found'],
    [{ status: 401 }, 'not_authenticated'],
    [{ body: { error: { code: 'server_error' } }, status: 500 }, 'unavailable'],
  ])('maps %j to %s', async (response, code) => {
    expect(await runJobAction(client(response), 't', '1', 'end-early')).toEqual({ code, ok: false })
  })

  it('reports an unreachable CMS as unavailable', async () => {
    expect(await runJobAction(client(new Error('down')), 't', '1', 'cancel')).toEqual({ code: 'unavailable', ok: false })
  })

  it('knows the three actions only', () => {
    expect(['end-early', 'cancel', 'relist'].every(isJobAction)).toBe(true)
    expect(isJobAction('approve')).toBe(false)
  })
})
