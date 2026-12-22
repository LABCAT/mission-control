import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { savedJobsCollection } from './collections/saved-jobs'
import { isJobSavedEndpoint, listSavedJobsEndpoint, saveJobEndpoint, unsaveJobEndpoint } from './saved-jobs-endpoints'

const seeker = { id: 5, tenants: [{ role: 'seeker', tenant: 1 }] }
const employer = { id: 6, organisation: 10, tenants: [{ role: 'employer', tenant: 1 }] }
const publishedJob = { id: 7, status: 'published', tenant: 1 }

const reqFor = ({
  body,
  existing = [],
  routeParams = {},
  user,
}: {
  body?: unknown
  existing?: unknown[]
  routeParams?: Record<string, string>
  user: unknown
}) => {
  const find = vi.fn(async (_args: Record<string, unknown>) => ({ docs: existing, totalDocs: existing.length }))
  const findByID = vi.fn(async ({ id }: { id: unknown }) => {
    if (String(id) !== '7') throw new Error('not found')
    return publishedJob
  })
  const create = vi.fn(async (_args: Record<string, unknown>) => ({ id: 99 }))
  const del = vi.fn(async (_args: Record<string, unknown>) => ({ docs: existing }))
  const request = new Request('https://cms.example/api/saved-jobs', {
    body: body === undefined ? undefined : JSON.stringify(body),
    method: body === undefined ? 'GET' : 'POST',
  })

  return {
    create,
    del,
    find,
    req: Object.assign(request, { payload: { create, delete: del, find, findByID }, routeParams, user }) as unknown as PayloadRequest,
  }
}

describe('saved jobs endpoints @S-053', () => {
  it('rejects guests with 401 and non-seekers with 403', async () => {
    expect((await listSavedJobsEndpoint().handler(reqFor({ user: null }).req)).status).toBe(401)
    expect((await saveJobEndpoint().handler(reqFor({ body: { jobId: 7 }, user: employer }).req)).status).toBe(403)
  })

  it('lists only the signed-in seeker\'s saved jobs', async () => {
    const { find, req } = reqFor({ existing: [{ id: 1, job: publishedJob, tenant: 1 }], user: seeker })
    const response = await listSavedJobsEndpoint().handler(req)

    expect(response.status).toBe(200)
    expect((await response.json()).docs).toHaveLength(1)
    expect(find.mock.calls[0]?.[0]).toMatchObject({
      where: { and: [{ user: { equals: 5 } }, { tenant: { in: [1] } }] },
    })
  })

  it('saves a published job with the user from the session and the tenant from the job', async () => {
    const { create, req } = reqFor({ body: { jobId: 7, user: 999, tenant: 999 }, user: seeker })
    const response = await saveJobEndpoint().handler(req)

    expect(response.status).toBe(201)
    expect(create.mock.calls[0]?.[0]).toMatchObject({ data: { job: 7, tenant: 1, user: 5 } })
  })

  it('does not save a job of a site the seeker does not belong to', async () => {
    const otherSite = { ...publishedJob, tenant: 2 }
    const { create, req } = reqFor({ body: { jobId: 7 }, user: seeker })
    req.payload.findByID = vi.fn(async () => otherSite) as never

    expect((await saveJobEndpoint().handler(req)).status).toBe(404)
    expect(create).not.toHaveBeenCalled()
  })

  it('does not save the same job twice', async () => {
    const { create, req } = reqFor({ body: { jobId: 7 }, existing: [{ id: 3 }], user: seeker })
    const response = await saveJobEndpoint().handler(req)

    expect(response.status).toBe(200)
    expect(create).not.toHaveBeenCalled()
  })

  it('stops saving at the list limit, so every saved job stays listed', async () => {
    const full = reqFor({ body: { jobId: 7 }, user: seeker })
    full.find.mockImplementation(async (query: Record<string, unknown>) =>
      (query.where as { and?: unknown[] }).and?.length === 1 || !(query.where as { and?: unknown[] }).and?.some((c) => 'job' in (c as object))
        ? { docs: [{ id: 1 }], totalDocs: 100 }
        : { docs: [], totalDocs: 0 },
    )

    expect((await saveJobEndpoint().handler(full.req)).status).toBe(409)
    expect(full.create).not.toHaveBeenCalled()
  })

  it('answers 404 for a missing job and 400 without a job id', async () => {
    expect((await saveJobEndpoint().handler(reqFor({ body: { jobId: 8 }, user: seeker }).req)).status).toBe(404)
    expect((await saveJobEndpoint().handler(reqFor({ body: {}, user: seeker }).req)).status).toBe(400)
  })

  it('removes only the seeker\'s own saved job', async () => {
    const own = reqFor({ existing: [{ id: 3 }], routeParams: { id: '3' }, user: seeker })
    expect((await unsaveJobEndpoint().handler(own.req)).status).toBe(200)
    expect(own.del.mock.calls[0]?.[0]).toMatchObject({
      where: { and: [{ id: { equals: '3' } }, { user: { equals: 5 } }, { tenant: { in: [1] } }] },
    })

    const other = reqFor({ existing: [], routeParams: { id: '4' }, user: seeker })
    expect((await unsaveJobEndpoint().handler(other.req)).status).toBe(404)
  })

  it('reports whether a job is saved, and false for guests', async () => {
    const saved = reqFor({ existing: [{ id: 3 }], routeParams: { jobId: '7' }, user: seeker })
    expect(await (await isJobSavedEndpoint().handler(saved.req)).json()).toEqual({ saved: true })

    const guest = reqFor({ routeParams: { jobId: '7' }, user: null })
    expect(await (await isJobSavedEndpoint().handler(guest.req)).json()).toEqual({ saved: false })
  })

  describe('on a site (site key)', () => {
    const twoSites = { id: 5, tenants: [{ role: 'seeker', tenant: 1 }, { role: 'seeker', tenant: 2 }] }

    /** A request carrying a site key that resolves to `tenant` (`aggregate` for the shared tenant). */
    const withSiteKey = (
      args: Parameters<typeof reqFor>[0],
      tenant: { id: number; isAggregate?: boolean },
    ) => {
      const harness = reqFor(args)
      const savedFind = harness.find
      const find = vi.fn(async (query: Record<string, unknown>) =>
        query.collection === 'site-keys'
          ? { docs: [{ id: 1, tenant: { id: tenant.id, isAggregate: tenant.isAggregate ?? false } }], totalDocs: 1 }
          : savedFind(query),
      )
      harness.req.headers.set('x-site-key', 'sk_test')
      Object.assign(harness.req.payload, { find })

      return { ...harness, find, savedFind }
    }

    it('lists only the site\'s tenant, not the seeker\'s other sites', async () => {
      const { req, savedFind } = withSiteKey({ user: twoSites }, { id: 2 })
      await listSavedJobsEndpoint().handler(req)

      expect(savedFind.mock.calls[0]?.[0]).toMatchObject({
        where: { and: [{ user: { equals: 5 } }, { tenant: { in: [2] } }] },
      })
    })

    it('lists nothing when the seeker does not belong to the site', async () => {
      const { req, savedFind } = withSiteKey({ user: seeker }, { id: 9 })
      const response = await listSavedJobsEndpoint().handler(req)

      expect(await response.json()).toEqual({ docs: [], totalDocs: 0 })
      expect(savedFind).not.toHaveBeenCalled()
    })

    it('does not save a job of another site the seeker belongs to', async () => {
      const { create, req } = withSiteKey({ body: { jobId: 7 }, user: twoSites }, { id: 2 })

      // The job (tenant 1) is on a site the seeker belongs to, but not the one asking.
      expect((await saveJobEndpoint().handler(req)).status).toBe(404)
      expect(create).not.toHaveBeenCalled()
    })

    it('saves a job of the site', async () => {
      const { create, req } = withSiteKey({ body: { jobId: 7 }, user: twoSites }, { id: 1 })

      expect((await saveJobEndpoint().handler(req)).status).toBe(201)
      expect(create.mock.calls[0]?.[0]).toMatchObject({ data: { job: 7, tenant: 1, user: 5 } })
    })

    it('only removes and checks saved jobs of the site', async () => {
      const unsave = withSiteKey({ existing: [{ id: 3 }], routeParams: { id: '3' }, user: twoSites }, { id: 2 })
      await unsaveJobEndpoint().handler(unsave.req)
      expect(unsave.del.mock.calls[0]?.[0]).toMatchObject({
        where: { and: [{ id: { equals: '3' } }, { user: { equals: 5 } }, { tenant: { in: [2] } }] },
      })

      const check = withSiteKey({ existing: [], routeParams: { jobId: '7' }, user: twoSites }, { id: 2 })
      await isJobSavedEndpoint().handler(check.req)
      expect(check.savedFind.mock.calls[0]?.[0]).toMatchObject({
        where: { and: [{ user: { equals: 5 } }, { job: { equals: '7' } }, { tenant: { in: [2] } }] },
      })
    })

    it('sees nothing for a site key that is sent but unknown, never the seeker\'s other tenants', async () => {
      const harness = reqFor({ user: twoSites })
      const savedFind = harness.find
      Object.assign(harness.req.payload, {
        find: vi.fn(async (query: Record<string, unknown>) =>
          query.collection === 'site-keys' ? { docs: [], totalDocs: 0 } : savedFind(query),
        ),
      })
      harness.req.headers.set('x-site-key', 'sk_revoked')

      expect(await (await listSavedJobsEndpoint().handler(harness.req)).json()).toEqual({ docs: [], totalDocs: 0 })
      expect(savedFind).not.toHaveBeenCalled()
    })

    it('treats an aggregate site key as no site: the seeker\'s own tenants', async () => {
      const { req, savedFind } = withSiteKey({ user: twoSites }, { id: 3, isAggregate: true })
      await listSavedJobsEndpoint().handler(req)

      expect(savedFind.mock.calls[0]?.[0]).toMatchObject({
        where: { and: [{ user: { equals: 5 } }, { tenant: { in: [1, 2] } }] },
      })
    })
  })

  it('has no versions, no client writes and a unique user + job index', () => {
    const collection = savedJobsCollection()

    expect(collection.versions).toBe(false)
    expect(collection.indexes).toContainEqual({ fields: ['user', 'job'], unique: true })
    const access = collection.access as Record<string, (args: { req: { user: unknown } }) => unknown>
    expect(access.create?.({ req: { user: seeker } })).toBe(false)
    expect(access.read?.({ req: { user: seeker } })).toEqual({ user: { equals: 5 } })
    expect(access.read?.({ req: { user: null } })).toBe(false)
  })
})
