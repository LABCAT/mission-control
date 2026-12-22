import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { alertEndpoints } from './endpoints'

const seeker = {
  id: 5,
  collection: 'users',
  email: 'ana@example.com',
  tenants: [{ role: 'seeker', tenant: 1 }],
}
const employer = { ...seeker, id: 6, tenants: [{ role: 'employer', tenant: 1 }] }

const row = { active: true, confirmed: true, email: 'ana@example.com', frequency: 'daily', id: 11, keywords: 'nurse' }

const build = ({ body, user = seeker, viewAs = false }: { body?: unknown; user?: unknown; viewAs?: boolean } = {}) => {
  const alertFinds: Record<string, any>[] = []
  const update = vi.fn(async () => ({}))
  const remove = vi.fn(async () => ({}))
  const find = vi.fn(async (args: Record<string, any>) => {
    if (args.collection === 'site-keys') return { docs: [{ id: 1, tenant: { id: 1, isAggregate: false } }], totalDocs: 1 }
    if (args.collection === 'tenants') return { docs: [{ id: 1, name: 'Vwok', slug: 'vwok' }], totalDocs: 1 }
    alertFinds.push(args)

    return { docs: [row], totalDocs: 1 }
  })
  const request = new Request('https://cms.example/api/tenants/vwok/alerts/account/alerts', {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'x-site-key': 'sk_a' },
    method: body === undefined ? 'GET' : 'POST',
  })
  const req = Object.assign(request, {
    payload: {
      create: vi.fn(async () => ({})),
      db: { findOne: vi.fn(async () => user) },
      delete: remove,
      find,
      logger: { error: vi.fn() },
      secret: 's',
      update,
    },
    routeParams: { slug: 'vwok' },
    t: (key: string) => key,
    user: user && viewAs ? { ...(user as object), _viewAs: { by: 1, expiresAt: Date.now() + 1000, sid: 'v', tenant: 1 } } : user,
  }) as unknown as PayloadRequest

  return { alertFinds, remove, req, update }
}

const endpoints = alertEndpoints({ turnstile: { enabled: false } })
const at = (method: string, path: string) =>
  endpoints.find((endpoint) => endpoint.method === method && endpoint.path.endsWith(`/${path}`))!

describe('seeker alerts endpoints @S-396', () => {
  it('answers guests with 401 and non-seekers with 403', async () => {
    expect((await at('get', 'account/alerts').handler(build({ user: null }).req)).status).toBe(401)
    expect((await at('get', 'account/alerts').handler(build({ user: employer }).req)).status).toBe(403)
  })

  it('lists only the alerts of the signed-in address on this site', async () => {
    const { alertFinds, req } = build()
    const response = await at('get', 'account/alerts').handler(req)
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.alerts).toEqual([
      { active: true, confirmed: true, frequency: 'daily', id: 11, summary: '“nurse”' },
    ])
    expect(JSON.stringify(alertFinds[0]!.where)).toContain('ana@example.com')
    expect(JSON.stringify(alertFinds[0]!.where)).toContain('"tenant"')
    expect(JSON.stringify(body)).not.toContain('ana@example.com')
  })

  it('updates and deletes by id, always scoped to the session address, never one in the body', async () => {
    const edit = build({ body: { active: false, email: 'someone@else.com', frequency: 'weekly', id: 11 } })
    expect((await at('post', 'account/alerts/update').handler(edit.req)).status).toBe(200)
    expect(JSON.stringify(edit.alertFinds[0]!.where)).toContain('ana@example.com')
    expect(JSON.stringify(edit.alertFinds[0]!.where)).not.toContain('someone@else.com')
    expect(edit.update).toHaveBeenCalledWith(expect.objectContaining({ data: { active: false, frequency: 'weekly' }, id: 11 }))

    const gone = build({ body: { id: 11 } })
    expect((await at('post', 'account/alerts/remove').handler(gone.req)).status).toBe(200)
    expect(gone.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 11 }))
  })

  it('refuses writes during a view-as session', async () => {
    for (const path of ['account/alerts/update', 'account/alerts/remove']) {
      const { remove, req, update } = build({ body: { active: false, id: 11 }, viewAs: true })
      const response = await at('post', path).handler(req)

      expect(response.status).toBe(403)
      expect((await response.json()).error.code).toBe('view_as_blocked')
      expect(update).not.toHaveBeenCalled()
      expect(remove).not.toHaveBeenCalled()
    }
  })
})
