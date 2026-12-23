import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { myApplicationsEndpoint } from './my-applications-endpoint'

const seeker = { id: 5, tenants: [{ role: 'seeker', tenant: 1 }, { role: 'seeker', tenant: 2 }] }
const employer = { id: 6, organisation: 10, tenants: [{ role: 'employer', tenant: 1 }] }

const reqFor = (user: unknown, { key, query }: { key?: { aggregate?: boolean; sent?: string; tenant?: number }; query?: Record<string, string> } = {}) => {
  const rows = [
    { id: 1, createdAt: '2026-12-01', job: { id: 7, slug: 'cook', status: 'published', title: 'Cook' }, message: 'secret', phone: '123', tenant: 1 },
  ]
  const find = vi.fn(async (args: Record<string, unknown>) =>
    args.collection === 'site-keys'
      ? { docs: key?.tenant === undefined ? [] : [{ id: 1, tenant: { id: key.tenant, isAggregate: key.aggregate ?? false } }], totalDocs: 1 }
      : { docs: rows, totalDocs: 1, totalPages: 1 },
  )
  const request = new Request('https://cms.example/api/applications/mine', { headers: key?.sent ? { 'x-site-key': key.sent } : {} })

  return { find, req: Object.assign(request, { payload: { find }, query, user }) as unknown as PayloadRequest }
}

const appFind = (find: ReturnType<typeof reqFor>['find']) =>
  find.mock.calls.map((call) => call[0]).find((args) => args.collection !== 'site-keys')

describe('my applications endpoint @S-394', () => {
  it('rejects guests with 401 and non-seekers with 403', async () => {
    expect((await myApplicationsEndpoint().handler(reqFor(null).req)).status).toBe(401)
    expect((await myApplicationsEndpoint().handler(reqFor(employer).req)).status).toBe(403)
  })

  it('lists only the seeker\'s own applications, without private fields', async () => {
    const { find, req } = reqFor(seeker)
    const body = await (await myApplicationsEndpoint().handler(req)).json()

    expect(appFind(find)).toMatchObject({
      where: { and: [{ applicant: { equals: 5 } }, { tenant: { in: [1, 2] } }] },
    })
    expect(body.docs[0]).toEqual({ id: 1, createdAt: '2026-12-01', job: { id: 7, expiresAt: null, slug: 'cook', status: 'published', title: 'Cook' }, status: 'open', tenant: 1 })
    expect(JSON.stringify(body)).not.toMatch(/secret|phone/)
  })

  it('limits the list to the site of the site key, and to nothing for an unknown or foreign one', async () => {
    const site = reqFor(seeker, { key: { sent: 'sk_a', tenant: 2 } })
    await myApplicationsEndpoint().handler(site.req)
    expect(appFind(site.find)).toMatchObject({ where: { and: [{ applicant: { equals: 5 } }, { tenant: { in: [2] } }] } })

    for (const key of [{ sent: 'sk_revoked' }, { sent: 'sk_other', tenant: 9 }]) {
      const none = reqFor(seeker, { key })
      expect(await (await myApplicationsEndpoint().handler(none.req)).json()).toEqual({ docs: [], totalDocs: 0, totalPages: 0 })
      expect(appFind(none.find)).toBeUndefined()
    }
  })

  it('derives a status from the job: open, closed or removed', async () => {
    const rows = [
      { id: 1, job: { id: 7, slug: 'a', status: 'published', title: 'A' }, tenant: 1 },
      { id: 2, job: { id: 8, slug: 'b', status: 'expired', title: 'B' }, tenant: 1 },
      { id: 3, job: { id: 9, expiresAt: '2020-01-01T00:00:00.000Z', slug: 'c', status: 'published', title: 'C' }, tenant: 1 },
      { id: 4, job: 12, tenant: 1 },
    ]
    const { req } = reqFor(seeker)
    ;(req.payload.find as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ docs: rows, totalDocs: 4, totalPages: 1 }))
    const body = await (await myApplicationsEndpoint().handler(req)).json()

    expect(body.docs.map((doc: { status: string }) => doc.status)).toEqual(['open', 'closed', 'closed', 'unavailable'])
  })

  it('pages, and ignores a bad page number', async () => {
    const paged = reqFor(seeker, { query: { page: '4' } })
    await myApplicationsEndpoint().handler(paged.req)
    expect(appFind(paged.find)).toMatchObject({ page: 4 })

    const bad = reqFor(seeker, { query: { page: 'x' } })
    await myApplicationsEndpoint().handler(bad.req)
    expect(appFind(bad.find)).toMatchObject({ page: 1 })
  })
})
