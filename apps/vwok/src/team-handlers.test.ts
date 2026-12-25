import { afterEach, describe, expect, it, vi } from 'vitest'

import { handleTeamAction, loadTeamPage, teamNoticeText, type TeamEnv } from './team-handlers'

const env: TeamEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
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

const urlOf = (spy: ReturnType<typeof mockCMS>, call = 0) => String(spy.mock.calls[call]![0])
const sent = (spy: ReturnType<typeof mockCMS>, call = 0) => JSON.parse((spy.mock.calls[call]![1] as RequestInit).body as string)

const post = (fields: Record<string, string>, headers: Record<string, string> = { ...COOKIE, origin: ORIGIN }) =>
  new Request(`${ORIGIN}/account/team/x`, { body: new URLSearchParams(fields), headers, method: 'POST' })

const MEMBERS = {
  members: [
    { canBuy: true, email: 'o@x.test', firstName: 'Olu', id: 1, lastName: null, passwordHash: 'x', role: 'owner', useCredits: true },
    { canBuy: false, email: 'm@x.test', firstName: null, id: 2, lastName: null, role: 'member', useCredits: false },
  ],
}
const INVITES = { invites: [{ canBuy: false, createdAt: '2026-12-01T00:00:00Z', email: 'new@x.test', expiresAt: '2026-12-08T00:00:00Z', id: 'a1b2c3d4e5f60718', useCredits: true }] }

describe('team page @S-060', () => {
  it('lists the members and open invites, with only the fields the page shows', async () => {
    const spy = mockCMS({ body: MEMBERS }, { body: INVITES })
    const page = await loadTeamPage(new Request(`${ORIGIN}/account/team`, { headers: COOKIE }), env)

    expect(page.kind).toBe('ready')
    if (page.kind !== 'ready') return
    expect(page.team.members).toHaveLength(2)
    expect(page.team.members[1]).toMatchObject({ canBuy: false, role: 'member', useCredits: false })
    expect(page.team.invites[0]).toMatchObject({ email: 'new@x.test', id: 'a1b2c3d4e5f60718' })
    expect(JSON.stringify(page)).not.toMatch(/passwordHash/)
    expect(urlOf(spy, 0)).toBe('https://cms.example/api/tenants/vwok/organisation/members')
    expect(urlOf(spy, 1)).toBe('https://cms.example/api/tenants/vwok/organisation/invites')
    expect((spy.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer jwt.a.b', 'x-site-key': 'sk_test' })
  })

  it('sends a visitor with no session to sign-in and back to the team', async () => {
    const spy = mockCMS({ body: MEMBERS })
    const page = await loadTeamPage(new Request(`${ORIGIN}/account/team`), env)

    expect(page).toMatchObject({ kind: 'redirect', location: '/account/sign-in?returnTo=%2Faccount%2Fteam' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('clears a session the CMS no longer accepts', async () => {
    mockCMS({ status: 401 })
    const page = await loadTeamPage(new Request(`${ORIGIN}/account/team`, { headers: COOKIE }), env)

    expect(page.kind).toBe('redirect')
    if (page.kind === 'redirect') expect(page.cookies.join('\n')).toMatch(/mc_session=; HttpOnly; Max-Age=0/)
  })

  it('tells a member who is not the owner, and reports an outage', async () => {
    mockCMS({ body: { error: { code: 'forbidden' } }, status: 403 })
    expect(await loadTeamPage(new Request(`${ORIGIN}/account/team`, { headers: COOKIE }), env)).toEqual({ kind: 'forbidden' })

    mockCMS({ status: 500 })
    expect(await loadTeamPage(new Request(`${ORIGIN}/account/team`, { headers: COOKIE }), env)).toEqual({ kind: 'unavailable' })
    expect(await loadTeamPage(new Request(`${ORIGIN}/account/team`, { headers: COOKIE }), {})).toEqual({ kind: 'unavailable' })
  })

  it('prints only notices it has text for', () => {
    expect(teamNoticeText('invited')).toMatch(/sent/)
    expect(teamNoticeText('constructor')).toBeNull()
    expect(teamNoticeText('<b>x</b>')).toBeNull()
    expect(teamNoticeText(null)).toBeNull()
  })
})

describe('team actions @S-060', () => {
  it('invites a colleague with the switches the owner ticked @S-099', async () => {
    const spy = mockCMS({ body: { emailSent: true, invite: {} }, status: 201 })
    const response = await handleTeamAction(post({ canBuy: 'on', email: ' New@X.test ' }), env, 'invite')

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account/team?notice=invited')
    expect(urlOf(spy)).toBe('https://cms.example/api/tenants/vwok/organisation/invites')
    // An unticked box sends nothing, so credits are off here and buying is on.
    expect(sent(spy)).toEqual({ canBuy: true, email: 'new@x.test', useCredits: false })
  })

  it('revokes an invite, removes a member and saves permissions @S-099', async () => {
    const revoke = mockCMS({ body: { ok: true } })
    expect((await handleTeamAction(post({ id: 'a1b2c3d4e5f60718' }), env, 'revoke')).headers.get('location')).toBe('/account/team?notice=revoked')
    expect(urlOf(revoke)).toBe('https://cms.example/api/tenants/vwok/organisation/invites/a1b2c3d4e5f60718/revoke')

    const remove = mockCMS({ body: { ok: true } })
    expect((await handleTeamAction(post({ id: '2' }), env, 'remove')).headers.get('location')).toBe('/account/team?notice=removed')
    expect(urlOf(remove)).toBe('https://cms.example/api/tenants/vwok/organisation/members/2/remove')

    const save = mockCMS({ body: { member: {} } })
    expect((await handleTeamAction(post({ id: '2', useCredits: 'on' }), env, 'permissions')).headers.get('location')).toBe(
      '/account/team?notice=saved',
    )
    expect(sent(save)).toEqual({ canBuy: false, useCredits: true })
  })

  it('shows the CMS refusal as a known notice, not its text', async () => {
    mockCMS({ body: { error: { code: 'already_member', message: '<script>' } }, status: 409 })
    expect((await handleTeamAction(post({ email: 'm@x.test' }), env, 'invite')).headers.get('location')).toBe('/account/team?notice=already_member')

    mockCMS({ body: { error: { code: 'forbidden' } }, status: 403 })
    expect((await handleTeamAction(post({ id: '2' }), env, 'remove')).headers.get('location')).toBe('/account/team?notice=forbidden')

    mockCMS({ body: { error: { code: 'something_new' } }, status: 500 })
    expect((await handleTeamAction(post({ id: '2' }), env, 'remove')).headers.get('location')).toBe('/account/team?notice=unavailable')
  })

  it('does not call the CMS for an empty address or an id that could change the path', async () => {
    const spy = mockCMS({ status: 200 })

    expect((await handleTeamAction(post({ email: '' }), env, 'invite')).headers.get('location')).toBe('/account/team?notice=invalid_request')
    expect((await handleTeamAction(post({ id: '../x' }), env, 'remove')).headers.get('location')).toBe('/account/team?notice=invalid_request')
    expect((await handleTeamAction(post({ id: 'a/b' }), env, 'revoke')).headers.get('location')).toBe('/account/team?notice=invalid_request')
    expect(spy).not.toHaveBeenCalled()
  })

  it('answers unavailable when the CMS cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))

    expect((await handleTeamAction(post({ id: '2' }), env, 'remove')).headers.get('location')).toBe('/account/team?notice=unavailable')
  })

  it('sends a visitor with no session to sign-in, and clears one the CMS refuses', async () => {
    const spy = mockCMS({ status: 200 })
    expect((await handleTeamAction(post({ id: '2' }, { origin: ORIGIN }), env, 'remove')).headers.get('location')).toBe(
      '/account/sign-in?returnTo=%2Faccount%2Fteam',
    )
    expect(spy).not.toHaveBeenCalled()

    mockCMS({ status: 401 })
    const response = await handleTeamAction(post({ id: '2' }), env, 'remove')
    expect(response.headers.get('location')).toBe('/account/sign-in?returnTo=%2Faccount%2Fteam')
    expect(response.headers.getSetCookie().join('\n')).toMatch(/mc_session=; HttpOnly; Max-Age=0/)
  })

  it('refuses another site, an unknown action and a missing configuration without calling the CMS', async () => {
    const spy = mockCMS({ status: 200 })

    expect((await handleTeamAction(post({ id: '2' }, { ...COOKIE, origin: 'https://evil.example' }), env, 'remove')).status).toBe(403)
    expect((await handleTeamAction(post({ id: '2' }), env, 'promote')).status).toBe(404)
    expect((await handleTeamAction(post({ id: '2' }), {}, 'remove')).status).toBe(503)
    expect(spy).not.toHaveBeenCalled()
  })
})
