import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadMyApplicationsPage } from './my-applications-handlers'

const env = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const page = (headers: Record<string, string> = {}) => new Request('https://vanuatuwok.vu/account/applications', { headers })

afterEach(() => vi.unstubAllGlobals())

describe('my applications page @S-394', () => {
  it('sends a guest to sign in and back, without calling the CMS', async () => {
    const spy = vi.fn()
    vi.stubGlobal('fetch', spy)

    expect(await loadMyApplicationsPage(page(), env)).toEqual({
      kind: 'redirect',
      location: '/account/sign-in?returnTo=%2Faccount%2Fapplications',
    })
    expect(spy).not.toHaveBeenCalled()
  })

  it('lists the seeker\'s rows, and maps 403 and failures', async () => {
    const signedIn = { cookie: 'mc_session=tok' }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ docs: [{ id: 1, job: { slug: 'cook', status: 'published', title: 'Cook' } }], totalPages: 1 })))
    expect(await loadMyApplicationsPage(page(signedIn), env)).toMatchObject({ kind: 'rows', rows: [{ title: 'Cook', closed: false }] })

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 403 })))
    expect((await loadMyApplicationsPage(page(signedIn), env)).kind).toBe('seekers-only')

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 500 })))
    expect((await loadMyApplicationsPage(page(signedIn), env)).kind).toBe('unavailable')
    expect((await loadMyApplicationsPage(page(signedIn), {})).kind).toBe('unavailable')
  })
})
