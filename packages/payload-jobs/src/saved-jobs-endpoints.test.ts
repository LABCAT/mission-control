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
    expect(find.mock.calls[0]?.[0]).toMatchObject({ where: { user: { equals: 5 } } })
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

  it('answers 404 for a missing job and 400 without a job id', async () => {
    expect((await saveJobEndpoint().handler(reqFor({ body: { jobId: 8 }, user: seeker }).req)).status).toBe(404)
    expect((await saveJobEndpoint().handler(reqFor({ body: {}, user: seeker }).req)).status).toBe(400)
  })

  it('removes only the seeker\'s own saved job', async () => {
    const own = reqFor({ existing: [{ id: 3 }], routeParams: { id: '3' }, user: seeker })
    expect((await unsaveJobEndpoint().handler(own.req)).status).toBe(200)
    expect(own.del.mock.calls[0]?.[0]).toMatchObject({
      where: { and: [{ id: { equals: '3' } }, { user: { equals: 5 } }] },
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
