import { afterEach, describe, expect, it, vi } from 'vitest'

import { handleRemove, handleSave, handleSavedIds, loadSavedPage, type SavedJobsEnv } from './saved-jobs-handlers'

const env: SavedJobsEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'

afterEach(() => vi.unstubAllGlobals())

const mockCMS = (status: number, body: unknown = {}) => {
  const spy = vi.fn(async (..._args: unknown[]) => Response.json(body, { status }))
  vi.stubGlobal('fetch', spy)

  return spy
}

const signedIn = { cookie: 'mc_session=tok' }
const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, {
    body: new URLSearchParams(fields),
    headers: { origin: ORIGIN, ...headers },
    method: 'POST',
  })

describe('save a job @S-053', () => {
  it('sends a guest to sign in and back to the job, without calling the CMS', async () => {
    const spy = mockCMS(201, { id: 1 })
    const response = await handleSave(post('/account/saved/save', { jobId: '7', returnTo: '/jobs/cook' }), env)

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account/sign-in?returnTo=%2Fjobs%2Fcook')
    expect(spy).not.toHaveBeenCalled()
  })

  it('saves for the signed-in seeker with only the job id, then shows the list', async () => {
    const spy = mockCMS(201, { id: 1, saved: true })
    const response = await handleSave(
      post('/account/saved/save', { jobId: '7', tenant: '99', user: '99' }, signedIn),
      env,
    )

    expect(response.headers.get('location')).toBe('/account/saved')
    const [, init] = spy.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({ jobId: '7' })
  })

  it('refuses a post from another site and a bad id', async () => {
    const spy = mockCMS(201, { id: 1 })

    expect((await handleSave(post('/x', { jobId: '7' }, { origin: 'https://evil.example', ...signedIn }), env)).status).toBe(403)
    expect((await handleSave(post('/x', { jobId: '../1' }, signedIn), env)).status).toBe(400)
    expect(spy).not.toHaveBeenCalled()
  })

  it('maps CMS answers: dead session signs in again, closed job and non-seeker show a notice', async () => {
    mockCMS(401)
    expect((await handleSave(post('/x', { jobId: '7', returnTo: '/jobs/cook' }, signedIn), env)).headers.get('location')).toBe(
      '/account/sign-in?returnTo=%2Fjobs%2Fcook',
    )
    mockCMS(404)
    expect((await handleSave(post('/x', { jobId: '7' }, signedIn), env)).headers.get('location')).toBe('/account/saved?error=not_found')
    mockCMS(403)
    expect((await handleSave(post('/x', { jobId: '7' }, signedIn), env)).headers.get('location')).toBe('/account/saved?error=seekers_only')
  })
})

describe('remove and list @S-053', () => {
  it('removes by id and treats an id that is not the seeker\'s as already gone', async () => {
    const spy = mockCMS(200, { saved: false })
    expect((await handleRemove(post('/x', { id: '3' }, signedIn), env)).headers.get('location')).toBe('/account/saved')
    expect((spy.mock.calls[0] as [string, RequestInit])[1].method).toBe('DELETE')

    mockCMS(404)
    expect((await handleRemove(post('/x', { id: '4' }, signedIn), env)).headers.get('location')).toBe('/account/saved')
  })

  it('redirects a guest to sign in, and lists rows for a seeker', async () => {
    expect(await loadSavedPage(new Request(`${ORIGIN}/account/saved`), env)).toEqual({
      kind: 'redirect',
      location: '/account/sign-in?returnTo=%2Faccount%2Fsaved',
    })

    mockCMS(200, { docs: [{ id: 1, job: { id: 7, slug: 'cook', status: 'published', title: 'Cook' } }] })
    const page = await loadSavedPage(new Request(`${ORIGIN}/account/saved`, { headers: signedIn }), env)
    expect(page).toMatchObject({ kind: 'rows', rows: [{ expired: false, href: '/jobs/cook', title: 'Cook' }] })
  })

  it('says unavailable when the CMS is down or unconfigured, never an empty list', async () => {
    mockCMS(500)
    expect((await loadSavedPage(new Request(`${ORIGIN}/account/saved`, { headers: signedIn }), env)).kind).toBe('unavailable')
    expect((await loadSavedPage(new Request(`${ORIGIN}/account/saved`, { headers: signedIn }), {})).kind).toBe('unavailable')
  })
})

describe('saved ids and limit @S-053', () => {
  it('answers a guest with no ids and calls nothing', async () => {
    const spy = mockCMS(200, { docs: [] })
    expect(await (await handleSavedIds(new Request(`${ORIGIN}/account/saved/ids`), env)).json()).toEqual({ ids: [] })
    expect(spy).not.toHaveBeenCalled()
  })

  it('returns the job ids of the seeker\'s list, uncached', async () => {
    mockCMS(200, { docs: [{ id: 1, job: { id: 7, slug: 'cook', status: 'published' } }, { id: 2, job: 9 }] })
    const response = await handleSavedIds(new Request(`${ORIGIN}/account/saved/ids`, { headers: signedIn }), env)

    expect(await response.json()).toEqual({ ids: ['7', '9'] })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('shows a notice when the list is full', async () => {
    mockCMS(409)
    expect((await handleSave(post('/x', { jobId: '7' }, signedIn), env)).headers.get('location')).toBe('/account/saved?error=limit_reached')
  })
})
