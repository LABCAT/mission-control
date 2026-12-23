import { afterEach, describe, expect, it, vi } from 'vitest'

import { handleSeekerPost, loadAlertsPage, loadProfilePage } from './seeker-account-handlers'

const env = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const get = (path: string, headers: Record<string, string> = {}) => new Request(`https://vanuatuwok.vu${path}`, { headers })
const signedIn = { cookie: 'mc_session=tok' }
const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = { origin: 'https://vanuatuwok.vu', ...signedIn }) =>
  new Request(`https://vanuatuwok.vu${path}`, { body: new URLSearchParams(fields), headers, method: 'POST' })

afterEach(() => vi.unstubAllGlobals())

describe('seeker account pages @S-395 @S-396', () => {
  it('sends a guest to sign in and back without calling the CMS', async () => {
    const spy = vi.fn()
    vi.stubGlobal('fetch', spy)

    expect(await loadAlertsPage(get('/account/alerts'), env)).toMatchObject({
      kind: 'redirect',
      location: '/account/sign-in?returnTo=%2Faccount%2Falerts',
    })
    expect(spy).not.toHaveBeenCalled()
  })

  it('loads the profile, and clears a session the CMS no longer accepts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ profile: { email: 'a@b.co', firstName: 'Ana' } })))
    expect(await loadProfilePage(get('/account/profile', signedIn), env)).toMatchObject({ kind: 'data', value: { email: 'a@b.co' } })

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 401 })))
    const dead = await loadProfilePage(get('/account/profile', signedIn), env)
    expect(dead).toMatchObject({ kind: 'redirect', location: '/account/sign-in?returnTo=%2Faccount%2Fprofile' })
    expect(dead.kind === 'redirect' && dead.cookies.join()).toContain('mc_session=')

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 403 })))
    expect((await loadProfilePage(get('/account/profile', signedIn), env)).kind).toBe('seekers-only')
    expect((await loadProfilePage(get('/account/profile', signedIn), {})).kind).toBe('unavailable')
  })
})

describe('seeker account form posts @S-395 @S-396', () => {
  it('refuses a post from another origin or without one, before calling the CMS', async () => {
    const spy = vi.fn()
    vi.stubGlobal('fetch', spy)

    expect((await handleSeekerPost(post('/account/profile/save', { firstName: 'A' }, { origin: 'https://evil.example', ...signedIn }), env, 'profile')).status).toBe(403)
    expect((await handleSeekerPost(post('/account/profile/save', { firstName: 'A' }, signedIn), env, 'profile')).status).toBe(403)
    expect(spy).not.toHaveBeenCalled()
  })

  it('saves the profile and answers with a notice key', async () => {
    const spy = vi.fn(async () => Response.json({ profile: { email: 'a@b.co' } }))
    vi.stubGlobal('fetch', spy)
    const response = await handleSeekerPost(post('/account/profile/save', { firstName: 'Ana', lastName: 'T' }), env, 'profile')

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account/profile?notice=profile_saved')
    expect(JSON.parse((spy.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ firstName: 'Ana', lastName: 'T' })
  })

  it('updates and deletes an alert, validating the form first', async () => {
    const spy = vi.fn(async () => Response.json({ alert: { frequency: 'weekly', id: 4, summary: 'x' }, ok: true }))
    vi.stubGlobal('fetch', spy)

    const saved = await handleSeekerPost(post('/account/alerts/update', { active: 'false', frequency: 'weekly', id: '4' }), env, 'alert-update')
    expect(saved.headers.get('location')).toBe('/account/alerts?notice=alert_saved')

    const removed = await handleSeekerPost(post('/account/alerts/remove', { id: '4' }), env, 'alert-remove')
    expect(removed.headers.get('location')).toBe('/account/alerts?notice=alert_removed')

    for (const fields of [{ active: 'yes', frequency: 'weekly', id: '4' }, { active: 'true', frequency: 'hourly', id: '4' }, { active: 'true', frequency: 'daily', id: '../4' }]) {
      expect((await handleSeekerPost(post('/account/alerts/update', fields), env, 'alert-update')).status).toBe(400)
    }
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('checks the password confirmation here, and reports a wrong current password', async () => {
    const spy = vi.fn(async () => Response.json({ error: { code: 'wrong_password' } }, { status: 400 }))
    vi.stubGlobal('fetch', spy)

    const mismatch = await handleSeekerPost(post('/account/sign-in-options/password', { confirmPassword: 'b', currentPassword: 'a', newPassword: 'c' }), env, 'password')
    expect(mismatch.headers.get('location')).toBe('/account/sign-in-options?notice=password_mismatch')
    expect(spy).not.toHaveBeenCalled()

    const wrong = await handleSeekerPost(post('/account/sign-in-options/password', { confirmPassword: 'new password', currentPassword: 'a', newPassword: 'new password' }), env, 'password')
    expect(wrong.headers.get('location')).toBe('/account/sign-in-options?notice=wrong_password')
  })

  it('tells the seeker when a view-as session blocked the change, and sends a guest to sign in', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: { code: 'view_as_blocked' } }, { status: 403 })))
    const blocked = await handleSeekerPost(post('/account/sign-in-options/sign-out-others', {}), env, 'sign-out-others')
    expect(blocked.headers.get('location')).toBe('/account/sign-in-options?notice=view_as_blocked')

    const guest = await handleSeekerPost(post('/account/profile/save', {}, { origin: 'https://vanuatuwok.vu' }), env, 'profile')
    expect(guest.headers.get('location')).toBe('/account/sign-in?returnTo=%2Faccount%2Fprofile')
  })
})
