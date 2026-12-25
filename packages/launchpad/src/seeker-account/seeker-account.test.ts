import { describe, expect, it, vi } from 'vitest'

import {
  changePassword,
  getProfile,
  listMyAlerts,
  noticeFor,
  parseAlertId,
  removeMyAlert,
  updateMyAlert,
} from './index'

const client = (response: () => Response | Promise<Response>) => {
  const fetch = vi.fn(async () => response())

  return { client: { cmsUrl: 'https://cms.example/', fetch: fetch as never, siteKey: 'sk_a', tenantSlug: 'vwok' }, fetch }
}

describe('seeker account client @S-395 @S-396', () => {
  it('sends the session and site key to the tenant account endpoints, and reads the profile', async () => {
    const { client: c, fetch } = client(() => Response.json({ profile: { email: 'a@b.co', firstName: 'Ana', lastName: null } }))

    expect(await getProfile(c, 'tok')).toEqual({ ok: true, value: { email: 'a@b.co', firstName: 'Ana', lastName: null } })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/account/profile')
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-site-key': 'sk_a' })
  })

  it('lists alerts and posts changes by id', async () => {
    const list = client(() => Response.json({ alerts: [{ active: false, confirmed: true, frequency: 'weekly', id: 3, summary: 'IT' }, { nope: 1 }] }))
    expect(await listMyAlerts(list.client, 'tok')).toEqual({
      ok: true,
      value: [{ active: false, confirmed: true, frequency: 'weekly', id: 3, summary: 'IT' }],
    })

    const edit = client(() => Response.json({ alert: { frequency: 'daily', id: 3, summary: 'IT' } }))
    expect((await updateMyAlert(edit.client, 'tok', 3, { active: true })).ok).toBe(true)
    expect(JSON.parse((edit.fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ active: true, id: 3 })

    const remove = client(() => Response.json({ ok: true }))
    expect((await removeMyAlert(remove.client, 'tok', 3)).ok).toBe(true)
    expect((remove.fetch.mock.calls[0] as unknown as [string])[0]).toMatch(/\/alerts\/account\/alerts\/remove$/)
  })

  // PJ-141: the client called `/account/alerts` while the alerts add-on serves `/alerts/account/alerts`,
  // so a seeker's alert page was a 503 on the real stack while every test (mocked fetch) passed.
  it('calls the paths the alerts add-on really serves @S-396', async () => {
    const urlOf = (c: { fetch: { mock: { calls: unknown[][] } } }) => c.fetch.mock.calls[0]![0] as string
    const base = 'https://cms.example/api/tenants/vwok/alerts/account/alerts'

    const list = client(() => Response.json({ alerts: [] }))
    await listMyAlerts(list.client, 'tok')
    expect(urlOf(list)).toBe(base)

    const edit = client(() => Response.json({ alert: { id: 3, summary: 'IT' } }))
    await updateMyAlert(edit.client, 'tok', 3, { active: true })
    expect(urlOf(edit)).toBe(`${base}/update`)
  })

  it('maps CMS errors to codes, and a dead CMS to unavailable', async () => {
    const wrong = client(() => Response.json({ error: { code: 'wrong_password' } }, { status: 400 }))
    expect(await changePassword(wrong.client, 'tok', { currentPassword: 'a', newPassword: 'b' })).toEqual({ code: 'wrong_password', ok: false })

    const viewAs = client(() => Response.json({ error: { code: 'view_as_blocked' } }, { status: 403 }))
    expect(await removeMyAlert(viewAs.client, 'tok', 1)).toEqual({ code: 'view_as_blocked', ok: false })

    expect(await getProfile(client(() => Response.json({}, { status: 401 })).client, 'tok')).toEqual({ code: 'not_authenticated', ok: false })
    expect(await getProfile(client(() => Response.json({}, { status: 403 })).client, 'tok')).toEqual({ code: 'not_seeker', ok: false })
    expect(await getProfile(client(() => Response.json({}, { status: 500 })).client, 'tok')).toEqual({ code: 'unavailable', ok: false })
    expect(await getProfile(client(() => { throw new Error('down') }).client, 'tok')).toEqual({ code: 'unavailable', ok: false })
  })

  it('accepts only short plain ids, and only known notices', () => {
    expect(parseAlertId('12')).toBe('12')
    expect(parseAlertId('../x')).toBeNull()
    expect(parseAlertId('')).toBeNull()
    expect(noticeFor('profile_saved')).toMatch(/saved/)
    expect(noticeFor('<script>')).toBeNull()
    expect(noticeFor('constructor')).toBeNull()
  })
})
