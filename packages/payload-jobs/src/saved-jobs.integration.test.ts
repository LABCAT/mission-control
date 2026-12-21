import type { CollectionConfig, PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { addOnCollection } from './add-ons'
import { jobsCollection } from './collections/jobs'
import { locationsCollection } from './collections/locations'
import { organisationField, organisationsCollection } from './collections/organisations'
import { savedJobsCollection } from './collections/saved-jobs'
import { isJobSavedEndpoint, listSavedJobsEndpoint, saveJobEndpoint, unsaveJobEndpoint } from './saved-jobs-endpoints'
import { withSavedJobsCleanup } from './saved-jobs-cleanup'
import { planCollection } from './plans'
import { resolvePayloadJobsSlugs } from './slugs'
import { taxonomyCollections } from './taxonomies'
import { bootTestPayload, type TestHarness } from './test'

const slugs = resolvePayloadJobsSlugs({})

/**
 * Saved jobs have required `user` and `job` columns. The database foreign keys are
 * `ON DELETE set null`, so deleting a job or a user a seeker saved must remove the saved rows
 * first, or the delete fails on the NOT NULL column.
 */
describe('saved jobs against a real database @S-053', () => {
  let harness: TestHarness

  beforeAll(async () => {
    const collections: CollectionConfig[] = [
      locationsCollection({ requireTenant: true, slug: slugs.locations }),
      organisationsCollection({
        mediaSlug: null,
        locationsSlug: slugs.locations,
        slug: slugs.organisations,
        tenantScoped: true,
      }),
      ...taxonomyCollections({ slugs, tenantScoped: true }),
      planCollection({ slugs, tenantScoped: true }),
      addOnCollection({ slugs, tenantScoped: true }),
      withSavedJobsCleanup(jobsCollection({ slugs, tenantScoped: true }), {
        field: 'job',
        savedJobsSlug: slugs.savedJobs,
      }),
      savedJobsCollection({ jobsSlug: slugs.jobs, slug: slugs.savedJobs }),
    ]

    harness = await bootTestPayload({
      collections,
      tenantData: () => ({ currency: 'VUV' }),
      tenantFields: [{ name: 'currency', type: 'text' }],
      userFields: [organisationField(true, slugs.organisations)],
      wrapUsers: (users) => withSavedJobsCleanup(users, { field: 'user', savedJobsSlug: slugs.savedJobs }),
    })
  })

  afterAll(async () => {
    if (harness) await harness.destroy()
  })

  const setup = async () => {
    const { payload, tenantA } = harness
    const create = async (collection: string, data: Record<string, unknown>) =>
      (await payload.create({ collection, data: { ...data, tenant: tenantA.id }, overrideAccess: true })) as { id: number }
    const n = `${Date.now()}${Math.floor(Math.random() * 1e6)}`
    const location = await create(slugs.locations, { kind: 'region', name: 'Shefa', slug: `shefa-${n}` })
    const organisation = await create(slugs.organisations, { location: location.id, name: 'Org', slug: `org-${n}` })
    const jobType = await create(slugs.jobTypes, { name: 'Full time', slug: `ft-${n}` })
    const category = await create(slugs.jobCategories, { name: 'Health', slug: `h-${n}` })
    const salaryBand = await create(slugs.salaryBands, { name: 'Band', slug: `b-${n}` })
    const plan = await create(slugs.plans, {
      allowedJobCategories: [category.id],
      allowedJobTypes: [jobType.id],
      durationDays: 30,
      key: `p-${n}`,
      name: 'Plan',
      price: 5000,
    })
    const job = await create(slugs.jobs, {
      categories: [category.id],
      jobType: jobType.id,
      location: [location.id],
      organisation: organisation.id,
      plan: plan.id,
      salaryBand: salaryBand.id,
      title: 'Nurse',
    })
    const seeker = (await payload.create({
      collection: 'users',
      data: { email: `seeker-${n}@example.invalid`, password: 'Passw0rd!Passw0rd!', role: 'user' },
      overrideAccess: true,
    })) as { id: number }
    const saved = await create(slugs.savedJobs, { job: job.id, user: seeker.id })

    return { create, job, saved, seeker }
  }

  /** A seeker of tenant A, a job in tenant A, and a request builder for the endpoints. */
  const endpointSetup = async () => {
    const { payload, tenantA } = harness
    const { create, job } = await setup()
    const n = `${Date.now()}${Math.floor(Math.random() * 1e6)}`
    const user = (await payload.create({
      collection: 'users',
      data: {
        email: `ep-seeker-${n}@example.invalid`,
        password: 'Passw0rd!Passw0rd!',
        role: 'user',
        tenants: [{ role: 'seeker', tenant: tenantA.id }],
      },
      overrideAccess: true,
    })) as { id: number }
    const asSeeker = { ...user, tenants: [{ role: 'seeker', tenant: tenantA.id }] }
    const reqFor = (
      method: string,
      { body, routeParams = {}, who = asSeeker }: { body?: unknown; routeParams?: Record<string, string>; who?: unknown } = {},
    ) =>
      Object.assign(
        new Request('https://cms.example/api/saved-jobs', {
          body: body === undefined ? undefined : JSON.stringify(body),
          method,
        }),
        { payload, routeParams, user: who },
      ) as unknown as PayloadRequest
    const publish = (id: number, data: Record<string, unknown> = {}) =>
      payload.update({ collection: slugs.jobs, data: { status: 'published', ...data }, id, overrideAccess: true })

    return { create, job, publish, reqFor, user }
  }

  const savedCount = async (id: number) =>
    (await harness.payload.find({ collection: slugs.savedJobs, overrideAccess: true, where: { id: { equals: id } } })).totalDocs

  it('deletes a job that a seeker saved, and removes the saved row', async () => {
    const { job, saved } = await setup()

    await harness.payload.delete({ collection: slugs.jobs, id: job.id, overrideAccess: true })

    expect(await savedCount(saved.id)).toBe(0)
  })

  it('deletes a seeker who saved a job, and removes the saved row', async () => {
    const { saved, seeker } = await setup()

    await harness.payload.delete({ collection: 'users', id: seeker.id, overrideAccess: true })

    expect(await savedCount(saved.id)).toBe(0)
  })

  it('saves a live job once, answers a repeat save with the same row, and lists and unsaves it', async () => {
    const { job, publish, reqFor } = await endpointSetup()
    await publish(job.id)

    const first = await saveJobEndpoint().handler(reqFor('POST', { body: { jobId: job.id } }))
    expect(first.status).toBe(201)
    const { id } = (await first.json()) as { id: number }

    const again = await saveJobEndpoint().handler(reqFor('POST', { body: { jobId: job.id } }))
    expect(again.status).toBe(200)
    expect(await again.json()).toEqual({ id, saved: true })

    // Two saves at once: neither may fail on the unique index.
    const other = await endpointSetup()
    await other.publish(other.job.id)
    const [a, b] = await Promise.all([
      saveJobEndpoint().handler(other.reqFor('POST', { body: { jobId: other.job.id } })),
      saveJobEndpoint().handler(other.reqFor('POST', { body: { jobId: other.job.id } })),
    ])
    expect([a.status, b.status].every((status) => status === 200 || status === 201)).toBe(true)

    const saved = await isJobSavedEndpoint().handler(reqFor('GET', { routeParams: { jobId: String(job.id) } }))
    expect(await saved.json()).toEqual({ saved: true })

    const list = (await (await listSavedJobsEndpoint().handler(reqFor('GET'))).json()) as { docs: { id: number }[] }
    expect(list.docs.map((doc) => doc.id)).toEqual([id])

    const removed = await unsaveJobEndpoint().handler(reqFor('DELETE', { routeParams: { id: String(id) } }))
    expect(removed.status).toBe(200)
    const gone = await isJobSavedEndpoint().handler(reqFor('GET', { routeParams: { jobId: String(job.id) } }))
    expect(await gone.json()).toEqual({ saved: false })
  })

  it('does not save a draft job or a published job that has expired', async () => {
    const { job, publish, reqFor } = await endpointSetup()

    const draft = await saveJobEndpoint().handler(reqFor('POST', { body: { jobId: job.id } }))
    expect(draft.status).toBe(404)

    await publish(job.id, { expiresAt: new Date(Date.now() - 60_000).toISOString() })
    const expired = await saveJobEndpoint().handler(reqFor('POST', { body: { jobId: job.id } }))
    expect(expired.status).toBe(404)
  })

  it('keeps one seeker out of another seeker\'s saved jobs', async () => {
    const mine = await endpointSetup()
    await mine.publish(mine.job.id)
    const saved = (await (await saveJobEndpoint().handler(mine.reqFor('POST', { body: { jobId: mine.job.id } }))).json()) as { id: number }

    const stranger = await endpointSetup()
    const attempt = await unsaveJobEndpoint().handler(
      stranger.reqFor('DELETE', { routeParams: { id: String(saved.id) } }),
    )
    expect(attempt.status).toBe(404)
    expect(await savedCount(saved.id)).toBe(1)
  })
})
