import type { CollectionConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { addOnCollection } from './add-ons'
import { jobsCollection } from './collections/jobs'
import { locationsCollection } from './collections/locations'
import { organisationField, organisationsCollection } from './collections/organisations'
import { savedJobsCollection } from './collections/saved-jobs'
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
describe('saved jobs when a job or user is deleted @S-053', () => {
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

    return { job, saved, seeker }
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
})
