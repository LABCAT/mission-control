import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { seekerAccountEndpoints } from './seeker-account'

const seeker = {
  id: 5,
  collection: 'users',
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Tari',
  tenants: [{ role: 'seeker', tenant: 1 }],
}
const employer = { ...seeker, id: 6, tenants: [{ role: 'employer', tenant: 1 }] }

/** Signed `sid` claim of a token, enough for `sessionIDOf`. */
const tokenFor = (sid: string) => `h.${btoa(JSON.stringify({ sid }))}.s`

const build = ({
  body,
  login,
  stored = seeker,
  user = seeker,
  viewAs = false,
}: {
  body?: unknown
  login?: () => Promise<unknown>
  stored?: unknown
  user?: unknown
  viewAs?: boolean
} = {}) => {
  const update = vi.fn(async (args: { data: Record<string, unknown> }) => ({ ...seeker, ...args.data }))
  let sessions = [{ id: 'current' }, { id: 'check' }, { id: 'other-a' }, { id: 'other-b' }]
  const dbUpdate = vi.fn(async (args: { data: { sessions: { id: string }[] } }) => {
    sessions = args.data.sessions
  })
  const db = {
    findOne: vi.fn(async () => ({ ...(stored as object), sessions })),
    updateOne: dbUpdate,
  }
  const find = vi.fn(async (args: { collection: string }) =>
    args.collection === 'site-keys'
      ? { docs: [{ id: 1, tenant: { id: 1, isAggregate: false } }], totalDocs: 1 }
      : { docs: [{ id: 1, slug: 'vwok' }], totalDocs: 1 },
  )
  const loginFn = vi.fn(login ?? (async () => ({ token: tokenFor('check') })))
  const request = new Request('https://cms.example/api/tenants/vwok/account/x', {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { authorization: `Bearer ${tokenFor('current')}`, 'x-site-key': 'sk_a' },
    method: body === undefined ? 'GET' : 'POST',
  })
  const req = Object.assign(request, {
    payload: { create: vi.fn(async () => ({})), db, find, login: loginFn, logger: { error: vi.fn() }, update },
    routeParams: { slug: 'vwok' },
    t: (key: string) => key,
    user: user && viewAs ? { ...(user as object), _viewAs: { by: 1, expiresAt: Date.now() + 1000, sid: 'v', tenant: 1 } } : user,
  }) as unknown as PayloadRequest

  return { db, dbUpdate, loginFn, req, update }
}

const endpointFor = (method: string, path: string, options = { rateLimiter: () => ({ limit: async () => ({ success: true }) }) }) =>
  seekerAccountEndpoints(options as never).find((e) => e.method === method && e.path.endsWith(`/${path}`))!

describe('seeker account endpoints @S-395', () => {
  it('answers guests with 401 and non-seekers with 403', async () => {
    expect((await endpointFor('get', 'profile').handler(build({ user: null }).req)).status).toBe(401)
    expect((await endpointFor('get', 'profile').handler(build({ stored: employer, user: employer }).req)).status).toBe(403)
  })

  it('returns only the signed-in seeker\'s own profile', async () => {
    const { req } = build()
    const body = await (await endpointFor('get', 'profile').handler(req)).json()

    expect(body).toEqual({ profile: { email: 'ana@example.com', firstName: 'Ana', lastName: 'Tari' } })
  })

  it('saves names for the session user, whatever the body says, and rejects long ones', async () => {
    const ok = build({ body: { firstName: ' Bea ', id: 99, lastName: '', email: 'x@y.z' } })
    const response = await endpointFor('post', 'profile').handler(ok.req)

    expect(response.status).toBe(200)
    expect(ok.update).toHaveBeenCalledWith(expect.objectContaining({ data: { firstName: 'Bea', lastName: null }, id: 5 }))

    const long = build({ body: { firstName: 'x'.repeat(101) } })
    expect((await endpointFor('post', 'profile').handler(long.req)).status).toBe(400)
    expect(long.update).not.toHaveBeenCalled()
  })

  it('refuses every write during a view-as session', async () => {
    for (const [path, body] of [
      ['profile', { firstName: 'Z' }],
      ['password', { currentPassword: 'a', newPassword: 'b'.repeat(10) }],
      ['sign-out-others', {}],
    ] as const) {
      const { dbUpdate, loginFn, req, update } = build({ body, viewAs: true })
      const response = await endpointFor('post', path).handler(req)

      expect(response.status).toBe(403)
      expect((await response.json()).error.code).toBe('view_as_blocked')
      expect(update).not.toHaveBeenCalled()
      expect(loginFn).not.toHaveBeenCalled()
      expect(dbUpdate).not.toHaveBeenCalled()
    }
  })

  it('changes the password after checking the current one, and signs out the other sessions', async () => {
    const { dbUpdate, loginFn, req, update } = build({ body: { currentPassword: 'old password', newPassword: 'new password 1' } })
    const response = await endpointFor('post', 'password').handler(req)

    expect(response.status).toBe(200)
    expect(loginFn).toHaveBeenCalledWith(expect.objectContaining({ data: { email: 'ana@example.com', password: 'old password' } }))
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ data: { password: 'new password 1' }, id: 5 }))
    // The check session and the two other devices are dropped; the current session is kept.
    expect(dbUpdate).toHaveBeenCalled()
    const kept = dbUpdate.mock.calls.at(-1)![0].data.sessions
    expect(kept.map(({ id }) => id)).toEqual(['current'])
  })

  it('rejects a wrong current password and a weak new one without changing anything', async () => {
    const wrong = build({ body: { currentPassword: 'nope', newPassword: 'new password 1' }, login: async () => { throw new Error('bad') } })
    const response = await endpointFor('post', 'password').handler(wrong.req)
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('wrong_password')
    expect(wrong.update).not.toHaveBeenCalled()

    const weak = build({ body: { currentPassword: 'old', newPassword: 'short' } })
    expect((await (await endpointFor('post', 'password').handler(weak.req)).json()).error.code).toBe('invalid_password')
    expect(weak.loginFn).not.toHaveBeenCalled()
  })

  it('limits password guessing', async () => {
    const limited = endpointFor('post', 'password', { rateLimiter: () => ({ limit: async () => ({ success: false }) }) })
    const { loginFn, req } = build({ body: { currentPassword: 'old', newPassword: 'new password 1' } })

    expect((await limited.handler(req)).status).toBe(429)
    expect(loginFn).not.toHaveBeenCalled()
  })
})
