import { createPayloadRequest, type CollectionConfig, type Field } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { superAdminAccess, type MissionControlUser } from './access'
import { accountJobsEndpoints, jobActionsFor } from './account-jobs'
import { endJobEarly } from './job-actions'
import { addOnCollection } from './add-ons'
import { jobsCollection } from './collections/jobs'
import { locationsCollection } from './collections/locations'
import { organisationField, organisationRoleField, organisationsCollection } from './collections/organisations'
import { couponCollection } from './coupons'
import { creditLedgerCollection, grantCredits, refuseDeleteWhileInCreditLedger } from './credits'
import { orderCollection, refuseDeleteWhileOrdered } from './orders'
import { planCollection, withPlanRestrictionGuards } from './plans'
import { tenantPublicationField } from './publication-settings'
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

const userFields: Field[] = [organisationField(), organisationRoleField()]
const tenantFields: Field[] = [{ name: 'currency', type: 'text' }, { name: 'timezone', type: 'text' }, tenantPublicationField()]

describe('account jobs and history endpoints', () => {
  let harness: TestHarness
  const system = { overrideAccess: true } as const
  const users: Record<string, User> = {}
  const orgs: Record<string, Doc> = {}
  const jobs: Record<string, Doc> = {}
  let category: Doc
  let plan: Doc
  let categoryB: Doc
  let keyA = ''
  let keyB = ''

  const endpoints = accountJobsEndpoints()
  const endpoint = (path: string, method: 'get' | 'post' = 'get') =>
    endpoints.find((entry) => entry.path === `/:slug/account/${path}` && entry.method === method)!

  const makeUser = async (label: string, tenants: User['tenants'], extra: Record<string, unknown> = {}): Promise<User> => {
    const doc = (await harness.payload.create({
      collection: 'users',
      data: { email: `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.invalid`, password: 'test-password', role: 'user', tenants, ...extra },
      ...system,
    })) as Doc
    return { collection: 'users', email: doc.email, id: doc.id, role: 'user', tenants, ...extra } as User
  }

  const org = async (tenant: number, name: string): Promise<Doc> =>
    (await harness.payload.create({
      collection: 'organisations',
      data: { name, slug: `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`, tenant },
      ...system,
    })) as Doc

  const job = async (organisation: Doc, title: string, extra: Record<string, unknown> = {}): Promise<Doc> =>
    (await harness.payload.create({
      collection: 'jobs',
      data: {
        categories: [String(organisation.tenant?.id ?? organisation.tenant) === String(harness.tenantA.id) ? category.id : categoryB.id],
        organisation: organisation.id,
        status: 'draft',
        tenant: organisation.tenant,
        title,
        ...extra,
      },
      ...system,
    })) as Doc


  /** The job form: a request as `user` with a JSON body, on the tenant named by `slug`. */
  const form = async (
    path: 'jobs' | 'jobs/:id',
    method: 'get' | 'post',
    { body, id, key = keyA, slug = harness.tenantA.slug, user = users.owner as null | User }: { body?: Record<string, unknown>; id?: number | string; key?: string; slug?: string; user?: null | User } = {},
  ) => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (key) headers.set('x-site-key', key)
    const req = await createPayloadRequest({
      payload: harness.payload,
      req: { headers, json: async () => body ?? {}, routeParams: { id: id === undefined ? undefined : String(id), slug } } as never,
      user: user as never,
    })
    const response = (await endpoint(path, method).handler(req)) as Response
    return { body: (await response.json()) as Record<string, any>, status: response.status }
  }

  /** A GET as `user`, on the tenant named by `slug`, with `key` as the site key. */
  const call = async (
    path: 'history' | 'jobs',
    { key = keyA, slug = harness.tenantA.slug, user = users.owner as null | User } = {},
  ) => {
    const headers = new Headers()
    if (key) headers.set('x-site-key', key)
    const req = await createPayloadRequest({
      payload: harness.payload,
      req: { headers, routeParams: { slug } } as never,
      user: user as never,
    })
    const response = (await endpoint(path).handler(req)) as Response
    return { body: (await response.json()) as Record<string, any>, status: response.status }
  }

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: [
        creditLedgerCollection(),
        orderCollection(),
        withHooksGuards(jobsCollection({ richTextDescription: false, withOrder: true })),
        couponCollection(),
        organisationsCollection({ mediaSlug: null }),
        planCollection(),
        addOnCollection(),
        locationsCollection({ requireTenant: true }),
        ...withPlanRestrictionGuards(taxonomyCollections({ tenantScoped: true })),
      ],
      globalCollections: [SiteKeys],
      tenantData: (which) => (which === 'A' ? { currency: 'VUV', timezone: 'Pacific/Efate' } : { currency: 'NZD', timezone: 'Pacific/Auckland' }),
      tenantFields,
      userFields,
    })
    const { payload, tenantA, tenantB } = harness

    orgs.brew = await org(tenantA.id, 'Brew')
    orgs.bank = await org(tenantA.id, 'Bank')
    orgs.shop = await org(tenantB.id, 'Shop')

    const employer = (tenant: number): User['tenants'] => [{ role: 'employer', tenant }]
    users.owner = await makeUser('owner', employer(tenantA.id), { organisation: orgs.brew.id, organisationRole: 'owner' })
    users.member = await makeUser('member', employer(tenantA.id), { organisation: orgs.brew.id, organisationRole: 'member' })
    users.stranger = await makeUser('stranger', employer(tenantA.id), { organisation: orgs.bank.id, organisationRole: 'owner' })
    users.ownerB = await makeUser('owner-b', employer(tenantB.id), { organisation: orgs.shop.id, organisationRole: 'owner' })
    users.noOrg = await makeUser('no-org', employer(tenantA.id))
    users.seeker = await makeUser('seeker', [{ role: 'seeker', tenant: tenantA.id }], { organisation: orgs.brew.id })
    // Member of both tenants, but their organisation belongs to tenant B.
    users.straddler = await makeUser('straddler', [{ role: 'employer', tenant: tenantA.id }, { role: 'employer', tenant: tenantB.id }], { organisation: orgs.shop.id, organisationRole: 'owner' })
    users.manager = await makeUser('manager', [{ role: 'tenant-admin', tenant: tenantA.id }])

    category = (await payload.create({ collection: 'job-categories', data: { name: 'Tourism', slug: 'tourism', tenant: tenantA.id }, ...system })) as Doc
    categoryB = (await payload.create({ collection: 'job-categories', data: { name: 'Retail', slug: 'retail', tenant: tenantB.id }, ...system })) as Doc

    plan = (await payload.create({ collection: 'plans', data: { durationDays: 30, jobCredits: 1, key: 'regular', name: 'Regular', price: 3900, tenant: tenantA.id }, ...system })) as Doc
    jobs.brewDraft = await job(orgs.brew, 'Brew draft', { plan: plan.id })
    jobs.brewLive = await job(orgs.brew, 'Brew barista', { expiresAt: '2030-01-01T00:00:00.000Z', publishedAt: '2029-12-01T00:00:00.000Z', status: 'published' })
    jobs.brewOld = await job(orgs.brew, 'Brew old', { status: 'published' })
    await endJobEarly({ jobId: jobs.brewOld.id, payload, req: await createPayloadRequest({ payload, user: users.owner as never }), tenantScoped: true, user: users.owner })
    jobs.bankLive = await job(orgs.bank, 'Bank teller', { status: 'published' })
    jobs.shopLive = await job(orgs.shop, 'Shop assistant', { status: 'published' })

    const order = (await payload.create({
      collection: 'orders',
      data: { currency: 'VUV', discount: 0, organisation: orgs.brew.id, paymentMethod: 'invoice', paymentProvider: 'invoice', status: 'paid', subtotal: 1, tax: 0, tenant: tenantA.id, total: 1 },
      ...system,
    })) as Doc
    await grantCredits({ credits: 2, order: order.id, payload })

    const keyForA = await generateSiteKey()
    await payload.create({ collection: 'site-keys', data: { keyHash: keyForA.keyHash, label: 'A', tenant: tenantA.id }, ...system })
    keyA = keyForA.key
    const keyForB = await generateSiteKey()
    await payload.create({ collection: 'site-keys', data: { keyHash: keyForB.keyHash, label: 'B', tenant: tenantB.id }, ...system })
    keyB = keyForB.key
  }, 120_000)

  afterAll(async () => {
    await harness?.destroy()
  })

  it('lists the signed-in employer’s own jobs with the actions each allows @S-044', async () => {
    const result = await call('jobs')
    expect(result.status).toBe(200)
    expect(result.body.organisation).toEqual({ id: orgs.brew.id, name: 'Brew' })
    const byTitle = Object.fromEntries((result.body.jobs as Doc[]).map((entry) => [entry.title, entry]))
    expect(Object.keys(byTitle).slice().sort()).toEqual(['Brew barista', 'Brew draft', 'Brew old'])
    expect(byTitle['Brew draft'].actions).toEqual(['cancel'])
    // A draft names its plan so it can be paid for; no other job does.
    expect(byTitle['Brew draft'].planId).toBe(plan.id)
    expect(byTitle['Brew barista'].planId).toBeNull()
    expect(byTitle['Brew old'].planId).toBeNull()
    expect(byTitle['Brew barista']).toMatchObject({ actions: ['end-early'], status: 'published' })
    expect(byTitle['Brew old'].actions).toEqual(['relist'])
    // Only what the dashboard shows: no organisation, order or tenant internals (a draft's plan id is how it is paid for).
    expect(Object.keys(byTitle['Brew draft']).slice().sort()).toEqual(['actions', 'expiresAt', 'id', 'planId', 'publishedAt', 'status', 'title'])
  })

  it('shows a colleague in the same organisation the same jobs @S-044', async () => {
    const result = await call('jobs', { user: users.member })
    expect(result.body.jobs.map((entry: Doc) => entry.id).slice().sort()).toEqual(
      [jobs.brewDraft.id, jobs.brewLive.id, jobs.brewOld.id].slice().sort(),
    )
  })

  it('never shows another organisation’s jobs, on the same tenant @S-044', async () => {
    const mine = await call('jobs', { user: users.stranger })
    expect(mine.body.organisation.name).toBe('Bank')
    expect(mine.body.jobs.map((entry: Doc) => entry.title)).toEqual(['Bank teller'])
    const titles = JSON.stringify((await call('jobs')).body)
    expect(titles).not.toContain('Bank teller')
    expect(titles).not.toContain('Shop assistant')
  })

  it('never shows another tenant’s jobs, even with that tenant’s own site key and slug @S-044', async () => {
    // Tenant B's employer on tenant B sees only their own.
    const own = await call('jobs', { key: keyB, slug: harness.tenantB.slug, user: users.ownerB })
    expect(own.body.jobs.map((entry: Doc) => entry.title)).toEqual(['Shop assistant'])

    // Tenant A's employer: a tenant B key with tenant B's slug, or tenant A's slug with B's key.
    for (const attempt of [
      { key: keyB, slug: harness.tenantB.slug },
      { key: keyB, slug: harness.tenantA.slug },
      { key: keyA, slug: harness.tenantB.slug },
    ]) {
      const result = await call('jobs', attempt)
      expect([401, 403, 404]).toContain(result.status)
      expect(JSON.stringify(result.body)).not.toContain('Shop assistant')
      expect(JSON.stringify(result.body)).not.toContain('Brew')
    }

    // A user of both tenants whose organisation belongs to tenant B is refused on tenant A.
    const crossed = await call('jobs', { user: users.straddler })
    expect(crossed.status).toBe(404)
    expect(JSON.stringify(crossed.body)).not.toContain('Shop')
    expect((await call('history', { user: users.straddler })).status).toBe(404)
  })

  it('refuses a signed-out caller, a missing site key, a seeker, site staff (who have no account) and an employer without an organisation @S-044', async () => {
    expect((await call('jobs', { user: null })).body.error.code).toBe('not_authenticated')
    expect((await call('jobs', { key: '' })).status).toBe(401)
    expect((await call('jobs', { user: users.seeker })).status).toBe(403)
    // Site staff are not account users: they sign in to the admin panel.
    expect((await call('jobs', { user: users.manager })).status).toBe(401)
    expect((await call('jobs', { user: users.noOrg })).status).toBe(404)
    // A tenant B employer is not a member of tenant A at all.
    expect((await call('jobs', { user: users.ownerB })).status).toBe(401)
  })

  it('reads the organisation from the user record, not the request @S-044', async () => {
    const headers = new Headers({ 'x-site-key': keyA })
    const req = await createPayloadRequest({
      payload: harness.payload,
      req: {
        headers,
        query: { organisation: String(orgs.bank.id) },
        routeParams: { id: String(orgs.bank.id), organisation: String(orgs.bank.id), slug: harness.tenantA.slug },
      } as never,
      user: users.owner as never,
    })
    const response = (await endpoint('jobs').handler(req)) as Response
    const body = (await response.json()) as Record<string, any>
    expect(body.organisation.name).toBe('Brew')
    expect(JSON.stringify(body)).not.toContain('Bank teller')
  })

  it('offers end-early only when the tenant allows it @S-044', async () => {
    await harness.payload.update({ collection: 'tenants', data: { jobPublication: { allowEndEarly: false } } as never, id: harness.tenantA.id, ...system })
    try {
      const result = await call('jobs')
      expect(result.body.jobs.find((entry: Doc) => entry.title === 'Brew barista').actions).toEqual([])
    } finally {
      await harness.payload.update({ collection: 'tenants', data: { jobPublication: { allowEndEarly: true } } as never, id: harness.tenantA.id, ...system })
    }
    expect(jobActionsFor('published', false)).toEqual([])
    expect(jobActionsFor('cancelled', true)).toEqual([])
  })


  it('creates a draft for the employer’s own organisation and resumes it @S-026', async () => {
    const created = await form('jobs', 'post', {
      body: { categories: [category.id], companyName: 'Brew Ltd', description: 'We roast coffee.\n\nSecond line\nthird line', displayedSalary: 'VT 60,000', title: 'Roaster' },
    })
    expect(created.status).toBe(201)
    expect(created.body.job).toMatchObject({ categories: [category.id], companyName: 'Brew Ltd', status: 'draft', title: 'Roaster' })
    // The text comes back as it went in, so the form resumes without loss.
    expect(created.body.job.description).toBe('We roast coffee.\n\nSecond line\nthird line')
    expect(created.body.job.descriptionPlain).toBe(true)

    const saved = (await harness.payload.findByID({ collection: 'jobs', id: created.body.job.id, depth: 0, ...system })) as Doc
    expect(saved).toMatchObject({ status: 'draft' })
    expect(String(saved.organisation)).toBe(String(orgs.brew.id))
    expect(String(saved.tenant)).toBe(String(harness.tenantA.id))
    expect(saved.plan ?? null).toBeNull()

    const resumed = await form('jobs/:id', 'get', { id: created.body.job.id })
    expect(resumed.body.job).toMatchObject({ description: created.body.job.description, id: created.body.job.id, title: 'Roaster' })
    // A colleague in the same organisation can pick it up.
    expect((await form('jobs/:id', 'get', { id: created.body.job.id, user: users.member })).status).toBe(200)
  })

  it('saves changes to a draft, and a new description replaces the old @S-026', async () => {
    const formatted = await job(orgs.brew, 'Formatted', { description: 'Original text' })
    const view = await form('jobs/:id', 'get', { id: formatted.id })
    expect(view.body.job).toMatchObject({ description: 'Original text', descriptionPlain: true })

    const kept = await form('jobs/:id', 'post', { body: { description: view.body.job.description, title: 'Formatted v2' }, id: formatted.id })
    expect(kept.status).toBe(200)
    const doc = (await harness.payload.findByID({ collection: 'jobs', id: formatted.id, depth: 0, ...system })) as Doc
    expect(doc).toMatchObject({ description: 'Original text', title: 'Formatted v2' })

    await form('jobs/:id', 'post', { body: { description: 'Plain now', title: 'Formatted v2' }, id: formatted.id })
    const replaced = (await harness.payload.findByID({ collection: 'jobs', id: formatted.id, depth: 0, ...system })) as Doc
    expect(replaced.description).toBe('Plain now')
  })

  it('cannot set the status, plan, tenant or organisation through the form @S-026', async () => {
    const created = await form('jobs', 'post', {
      body: { organisation: orgs.bank.id, plan: plan.id, status: 'published', tenant: harness.tenantB.id, title: 'Sneaky' },
    })
    expect(created.status).toBe(201)
    const doc = (await harness.payload.findByID({ collection: 'jobs', id: created.body.job.id, depth: 0, ...system })) as Doc
    expect(doc.status).toBe('draft')
    expect(doc.plan ?? null).toBeNull()
    expect(String(doc.organisation)).toBe(String(orgs.brew.id))
    expect(String(doc.tenant)).toBe(String(harness.tenantA.id))
  })

  it('asks for a title, an address that is an address, and a web address that is one @S-026', async () => {
    const result = await form('jobs', 'post', { body: { applicationsRecipient: 'nope', companyUrl: 'javascript:alert(1)', title: ' ' } })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('invalid_job')
    expect(result.body.error.problems.map((entry: { field: string }) => entry.field).sort()).toEqual(['applicationsRecipient', 'companyUrl', 'title'])
  })

  it('refuses a category of another tenant, naming the field @S-026', async () => {
    const result = await form('jobs', 'post', { body: { categories: [categoryB.id], title: 'Wrong site' } })
    expect(result.status).toBe(400)
    expect(JSON.stringify(result.body)).toMatch(/categories/)
  })

  it('only lets the owning organisation edit its own drafts, never a published job @S-026', async () => {
    // Another organisation, another tenant, and a job that is no longer a draft are all a 404.
    expect((await form('jobs/:id', 'get', { id: jobs.brewDraft.id, user: users.stranger })).status).toBe(404)
    expect((await form('jobs/:id', 'post', { body: { title: 'Hijack' }, id: jobs.brewDraft.id, user: users.stranger })).status).toBe(404)
    expect((await form('jobs/:id', 'get', { id: jobs.brewLive.id })).status).toBe(404)
    expect((await form('jobs/:id', 'post', { body: { title: 'Changed' }, id: jobs.brewLive.id })).status).toBe(404)
    expect((await form('jobs/:id', 'get', { id: jobs.shopLive.id })).status).toBe(404)
    expect((await form('jobs/:id', 'get', { id: 999999 })).status).toBe(404)
    const untouched = (await harness.payload.findByID({ collection: 'jobs', id: jobs.brewDraft.id, depth: 0, ...system })) as Doc
    expect(untouched.title).toBe('Brew draft')
  })

  it('refuses to create or change a draft during a view-as session @S-026', async () => {
    const viewing = {
      ...users.owner,
      _viewAs: { by: 1, expiresAt: Date.now() + 60_000, sid: 'v', tenant: harness.tenantA.id },
    } as unknown as User
    const before = await harness.payload.count({ collection: 'jobs' as never, overrideAccess: true })

    const created = await form('jobs', 'post', { body: { title: 'Viewed draft' }, user: viewing })
    expect(created.status).toBe(403)
    expect(created.body.error.code).toBe('view_as_blocked')

    const draft = await form('jobs', 'post', { body: { title: 'Mine' } })
    const changed = await form('jobs/:id', 'post', { body: { title: 'Changed' }, id: draft.body.job.id, user: viewing })
    expect(changed.status).toBe(403)

    expect((await harness.payload.count({ collection: 'jobs' as never, overrideAccess: true })).totalDocs).toBe(before.totalDocs + 1)
    expect((await form('jobs/:id', 'get', { id: draft.body.job.id })).body.job.title).toBe('Mine')
    // Reading is still allowed, so an admin can see what the employer sees.
    expect((await form('jobs/:id', 'get', { id: draft.body.job.id, user: viewing })).status).toBe(200)
  })

  it('refuses a signed-out caller, a seeker and a user with no organisation @S-026', async () => {
    expect((await form('jobs', 'post', { body: { title: 'x' }, user: null })).body.error.code).toBe('not_authenticated')
    expect((await form('jobs', 'post', { body: { title: 'x' }, user: users.seeker })).status).toBe(403)
    expect((await form('jobs', 'post', { body: { title: 'x' }, user: users.noOrg })).status).toBe(404)
    expect((await form('jobs', 'post', { body: { title: 'x' }, key: '' })).status).toBe(401)
  })

  it('returns the organisation’s history to its members only @S-069', async () => {
    const result = await call('history')
    expect(result.status).toBe(200)
    expect(result.body.organisation).toBe(orgs.brew.id)
    expect(result.body.totals.balance).toBe(2)
    expect(result.body.entries.some((entry: Doc) => entry.kind === 'credit')).toBe(true)
    expect(JSON.stringify(result.body)).not.toContain('Bank teller')

    const other = await call('history', { user: users.stranger })
    expect(other.body.organisation).toBe(orgs.bank.id)
    expect(other.body.totals.balance).toBe(0)
    expect((await call('history', { user: users.seeker })).status).toBe(403)
    expect((await call('history', { user: null })).status).toBe(401)
    expect((await call('history', { key: keyB, slug: harness.tenantB.slug })).status).toBe(401)
  })
})

/** The jobs collection with the delete guards the harness teardown expects. */
function withHooksGuards(collection: CollectionConfig): CollectionConfig {
  return {
    ...collection,
    hooks: {
      ...collection.hooks,
      beforeDelete: [
        refuseDeleteWhileInCreditLedger({ field: 'job', noun: 'job' }),
        refuseDeleteWhileOrdered({ field: 'jobs', noun: 'job' }),
        ...(collection.hooks?.beforeDelete ?? []),
      ],
    },
  }
}
