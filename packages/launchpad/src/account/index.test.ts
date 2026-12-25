import { describe, expect, it, vi } from 'vitest'

import { accountSections, isJobAction, loadAccountHistory, loadAccountJobs, runJobAction, type JobActionClient } from './index'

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

    expect(result).toEqual({ changed: true, checkoutInput: null, checkoutUrl: null, ok: true })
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
    const body = { checkoutInput: { jobId: 31, planId: 4 }, checkoutUrl: '/api/tenants/vwok/account/checkout' }
    const result = await runJobAction(client({ body }), 't', '9', 'relist')

    expect(result).toEqual({ changed: true, checkoutInput: { jobId: 31, planId: 4 }, checkoutUrl: body.checkoutUrl, ok: true })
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

describe('reading the dashboard from the CMS @S-044 @S-069', () => {
  const tenantClient = (response: { body?: unknown; status?: number } | Error, spy = vi.fn()) => ({
    ...client(response, spy),
    tenantSlug: 'vwok',
  })

  it('reads jobs from the tenant account path with the token and the site key', async () => {
    const spy = vi.fn()
    const body = { jobs: [{ actions: ['cancel'], id: 1, title: 'A' }], organisation: { id: 4, name: 'Brew' }, truncated: false }
    const result = await loadAccountJobs(tenantClient({ body }, spy), 'tok')

    expect(result).toEqual({ data: body, ok: true })
    expect(spy.mock.calls[0]![0]).toBe('https://cms.example/api/tenants/vwok/account/jobs')
    expect(spy.mock.calls[0]![1]).toMatchObject({
      headers: { authorization: 'Bearer tok', 'x-site-key': 'sk_test' },
      method: 'GET',
    })
  })

  it('reads the history', async () => {
    const spy = vi.fn()
    const body = { entries: [], totals: { balance: 0, creditsIn: 0, creditsOut: 0 } }

    expect(await loadAccountHistory(tenantClient({ body }, spy), 'tok')).toEqual({ data: body, ok: true })
    expect(spy.mock.calls[0]![0]).toBe('https://cms.example/api/tenants/vwok/account/history')
  })

  it('maps refusals to codes and treats a bad shape or a network error as unavailable', async () => {
    expect(await loadAccountJobs(tenantClient({ status: 401 }), 't')).toEqual({ code: 'not_authenticated', ok: false })
    expect(await loadAccountJobs(tenantClient({ status: 403 }), 't')).toEqual({ code: 'forbidden', ok: false })
    expect(await loadAccountJobs(tenantClient({ status: 404 }), 't')).toEqual({ code: 'not_found', ok: false })
    expect(await loadAccountJobs(tenantClient({ status: 500 }), 't')).toEqual({ code: 'unavailable', ok: false })
    expect(await loadAccountJobs(tenantClient({ body: { jobs: 'x' } }), 't')).toEqual({ code: 'unavailable', ok: false })
    expect(await loadAccountHistory(tenantClient({ body: {} }), 't')).toEqual({ code: 'unavailable', ok: false })
    expect(await loadAccountJobs(tenantClient(new Error('down')), 't')).toEqual({ code: 'unavailable', ok: false })
  })
})

describe('what the account page offers each user (PJ-145) @S-009', () => {
  it('shows a seeker the seeker pages only, and an employer the employer pages only', () => {
    expect(accountSections('seeker')).toEqual({ employer: false, seeker: true })
    expect(accountSections('employer')).toEqual({ employer: true, seeker: false })
  })

  it('hides nothing from staff or a user with no role', () => {
    for (const role of ['tenant-admin', 'editor', null, undefined]) {
      expect(accountSections(role)).toEqual({ employer: true, seeker: true })
    }
  })
})
