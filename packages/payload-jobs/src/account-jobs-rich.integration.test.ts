import { createPayloadRequest, type CollectionConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { superAdminAccess, type MissionControlUser } from './access'
import { accountJobsEndpoints } from './account-jobs'
import { addOnCollection } from './add-ons'
import { jobsCollection } from './collections/jobs'
import { locationsCollection } from './collections/locations'
import { organisationField, organisationRoleField, organisationsCollection } from './collections/organisations'
import { planCollection, withPlanRestrictionGuards } from './plans'
import { generateSiteKey } from './site-keys'
import { taxonomyCollections } from './taxonomies'
import { bootTestPayload, type TestHarness } from './test'

type User = MissionControlUser & { collection: 'users'; email: string; id: number; role: 'user' }
type Doc = Record<string, any> & { id: number }

const SiteKeys: CollectionConfig = {
  slug: 'site-keys',
  access: { create: superAdminAccess, read: superAdminAccess },
  fields: [
    { name: 'label', type: 'text', required: true },
    { name: 'tenant', type: 'relationship', relationTo: 'tenants', required: true },
    { name: 'keyHash', type: 'text', required: true, unique: true },
  ],
  versions: false,
}

/**
 * The job form against a jobs collection with the Lexical editor, as the real CMS has it (the
 * other account-jobs tests use a plain textarea): what an employer types is stored as Lexical JSON.
 */
describe('job description saved as Lexical @S-027', () => {
  let harness: TestHarness
  const system = { overrideAccess: true } as const
  let owner: User
  let key = ''
  let category: Doc
  let jobType: Doc

  const endpoints = accountJobsEndpoints({})
  const endpoint = (path: string, method: 'get' | 'post' = 'get') =>
    endpoints.find((entry) => entry.path === `/:slug/account/${path}` && entry.method === method)!

  const form = async (path: 'jobs' | 'jobs/:id', method: 'get' | 'post', { body, id }: { body?: Record<string, unknown>; id?: number | string } = {}) => {
    const req = await createPayloadRequest({
      payload: harness.payload,
      req: {
        headers: new Headers({ 'content-type': 'application/json', 'x-site-key': key }),
        json: async () => (method === 'post' ? { categories: [category.id], jobType: jobType.id, ...body } : {}),
        routeParams: { id: id === undefined ? undefined : String(id), slug: harness.tenantA.slug },
      } as never,
      user: owner as never,
    })
    const response = (await endpoint(path, method).handler(req)) as Response

    return { body: (await response.json()) as Record<string, any>, status: response.status }
  }
  const stored = async (id: number) =>
    (await harness.payload.findByID({ collection: 'jobs', depth: 0, id, ...system })) as Doc

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: [
        jobsCollection({ richTextDescription: true }),
        organisationsCollection({ mediaSlug: null }),
        planCollection(),
        addOnCollection(),
        locationsCollection({ requireTenant: true }),
        ...withPlanRestrictionGuards(taxonomyCollections({ tenantScoped: true })),
      ],
      globalCollections: [SiteKeys],
      tenantData: () => ({ currency: 'VUV', timezone: 'Pacific/Efate' }),
      tenantFields: [{ name: 'currency', type: 'text' }, { name: 'timezone', type: 'text' }],
      userFields: [organisationField(), organisationRoleField()],
    })
    const { payload, tenantA } = harness
    const organisation = (await payload.create({ collection: 'organisations', data: { name: 'Brew', slug: 'brew', tenant: tenantA.id }, ...system })) as Doc
    const user = (await payload.create({
      collection: 'users',
      data: { email: `rich-${Date.now()}@example.invalid`, organisation: organisation.id, organisationRole: 'owner', password: 'test-password', role: 'user', tenants: [{ role: 'employer', tenant: tenantA.id }] },
      ...system,
    })) as Doc
    owner = { collection: 'users', email: user.email, id: user.id, organisation: organisation.id, organisationRole: 'owner', role: 'user', tenants: [{ role: 'employer', tenant: tenantA.id }] } as unknown as User
    category = (await payload.create({ collection: 'job-categories', data: { name: 'Tourism', slug: 'tourism', tenant: tenantA.id }, ...system })) as Doc
    jobType = (await payload.create({ collection: 'job-types', data: { name: 'Full time', slug: 'full-time', tenant: tenantA.id }, ...system })) as Doc
    const generated = await generateSiteKey()
    await payload.create({ collection: 'site-keys', data: { keyHash: generated.keyHash, label: 'A', tenant: tenantA.id }, ...system })
    key = generated.key
  })

  afterAll(async () => {
    await harness?.destroy()
  })

  const TEXT = '## The role\n\nWe roast **fresh** beans. See [us](https://example.com).\n\n- Early starts\n- Latte art\n\n1. Apply\n2. Interview'

  it('stores headings, lists, bold and links as Lexical, and gives the same text back to edit', async () => {
    const created = await form('jobs', 'post', { body: { description: TEXT, title: 'Roaster' } })

    expect(created.status).toBe(201)
    expect(created.body.job.description).toBe(TEXT)
    expect(created.body.job.descriptionPlain).toBe(true)

    const { description } = await stored(created.body.job.id)
    const kinds = (description.root.children as { listType?: string; tag?: string; type: string }[]).map((node) => node.tag ?? node.listType ?? node.type)
    expect(kinds).toEqual(['h2', 'paragraph', 'ul', 'ol'])
    expect(JSON.stringify(description)).toContain('"url":"https://example.com"')
  })

  it('leaves the stored description alone when the text is saved unchanged, so a title edit rewrites nothing @S-027', async () => {
    const created = await form('jobs', 'post', { body: { description: TEXT, title: 'Roaster 2' } })
    const before = JSON.stringify((await stored(created.body.job.id)).description)

    const saved = await form('jobs/:id', 'post', { body: { description: TEXT, title: 'Roaster 2 v2' }, id: created.body.job.id })

    expect(saved.status).toBe(200)
    expect(JSON.stringify((await stored(created.body.job.id)).description)).toBe(before)
    expect((await stored(created.body.job.id)).title).toBe('Roaster 2 v2')
  })

  it('keeps a description formatted in the admin that the form cannot show, and says so @S-027', async () => {
    const created = await form('jobs', 'post', { body: { description: 'First', title: 'Admin formatted' } })
    const table = { root: { children: [{ children: [{ detail: 0, format: 8, mode: 'normal', style: '', text: 'Underlined', type: 'text', version: 1 }], direction: 'ltr', format: '', indent: 0, type: 'paragraph', version: 1 }], direction: 'ltr', format: '', indent: 0, type: 'root', version: 1 } }
    await harness.payload.update({ collection: 'jobs', data: { description: table } as never, id: created.body.job.id, ...system })

    const opened = await form('jobs/:id', 'get', { id: created.body.job.id })
    expect(opened.body.job).toMatchObject({ description: 'Underlined', descriptionPlain: false })

    // Saving the form with the text it showed changes the title only.
    await form('jobs/:id', 'post', { body: { description: opened.body.job.description, title: 'Admin formatted v2' }, id: created.body.job.id })
    expect(JSON.stringify((await stored(created.body.job.id)).description)).toContain('"format":8')

    // A new description replaces it.
    await form('jobs/:id', 'post', { body: { description: 'Replaced', title: 'Admin formatted v2' }, id: created.body.job.id })
    expect(JSON.stringify((await stored(created.body.job.id)).description)).not.toContain('"format":8')
  })

  it('strips an unsafe link from a description written through the admin or API @S-027', async () => {
    const created = await form('jobs', 'post', { body: { description: 'First', title: 'Hostile' } })
    const text = (value: string) => ({ detail: 0, format: 0, mode: 'normal', style: '', text: value, type: 'text', version: 1 })
    const link = (url: string) => ({ children: [text('click')], direction: 'ltr', fields: { linkType: 'custom', newTab: false, url }, format: '', indent: 0, type: 'link', version: 3 })
    const hostile = { root: { children: [{ children: [link('javascript:alert(1)'), link('https://ok.example/')], direction: 'ltr', format: '', indent: 0, type: 'paragraph', version: 1 }], direction: 'ltr', format: '', indent: 0, type: 'root', version: 1 } }
    await harness.payload.update({ collection: 'jobs', data: { description: hostile } as never, id: created.body.job.id, ...system })

    const saved = JSON.stringify((await stored(created.body.job.id)).description)
    expect(saved).not.toContain('javascript:')
    expect(saved).toContain('https://ok.example/')
  })

  it('stores no description for an empty box', async () => {
    const created = await form('jobs', 'post', { body: { description: '  ', title: 'Empty' } })

    expect(created.status).toBe(201)
    expect((await stored(created.body.job.id)).description ?? null).toBeNull()
  })
})
