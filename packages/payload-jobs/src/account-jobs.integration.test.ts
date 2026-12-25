import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createPayloadRequest, type CollectionConfig, type Field } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { superAdminAccess, type MissionControlUser } from './access'
import { accountJobsEndpoints, jobActionsFor } from './account-jobs'
import { endJobEarly } from './job-actions'
import { addOnCollection } from './add-ons'
import { jobsCollection } from './collections/jobs'
import { locationsCollection } from './collections/locations'
import { organisationField, organisationRoleField, organisationsCollection } from './collections/organisations'
import { createPublicJobFilesOverride } from './job-files-access'
import { couponCollection } from './coupons'
import { creditLedgerCollection, grantCredits, refuseDeleteWhileInCreditLedger } from './credits'
import { orderCollection, refuseDeleteWhileOrdered } from './orders'
import { planCollection, withPlanRestrictionGuards } from './plans'
import { tenantJobFormField } from './job-form-settings'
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

/** The tenant's own documents, as `apps/cms` has them: a PDF upload with a tenant. */
const Documents: CollectionConfig = {
  slug: 'documents',
  fields: [{ name: 'title', type: 'text', required: true }],
  upload: { mimeTypes: ['application/pdf'], staticDir: mkdtempSync(path.join(tmpdir(), 'mc-documents-')) },
  versions: false,
}

/** A small PDF with a real cross-reference table, so Payload's own structure check passes. */
const PDF_BYTES = (() => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = body.length
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  return `${body}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
})()

const userFields: Field[] = [organisationField(), organisationRoleField()]
const tenantFields: Field[] = [{ name: 'currency', type: 'text' }, { name: 'timezone', type: 'text' }, tenantPublicationField(), tenantJobFormField()]

describe('account jobs and history endpoints', () => {
  let harness: TestHarness
  const system = { overrideAccess: true } as const
  const users: Record<string, User> = {}
  const orgs: Record<string, Doc> = {}
  const jobs: Record<string, Doc> = {}
  let category: Doc
  let jobType: Doc
  let plan: Doc
  let categoryB: Doc
  let keyA = ''
  let keyB = ''

  const endpoints = accountJobsEndpoints({ documentsSlug: 'documents' })
  const endpoint = (path: string, method: 'delete' | 'get' | 'post' = 'get') =>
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
    path: 'jobs' | 'jobs/:id' | 'orders/:id',
    method: 'get' | 'post',
    { bare = false, body: given, id, key = keyA, slug = harness.tenantA.slug, user = users.owner as null | User }: { bare?: boolean; body?: Record<string, unknown>; id?: number | string; key?: string; slug?: string; user?: null | User } = {},
  ) => {
    // A valid form needs a job type and a category (S-028, S-029); `bare` sends exactly what the test gives.
    const body = bare || method === 'get' ? given : { categories: [category.id], jobType: jobType.id, ...given }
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

  /** A preview, a PDF upload (`file`) or a PDF removal: the routes the JSON form does not use. */
  const extra = async (
    path: 'jobs/:id/pdf' | 'jobs/:id/preview',
    method: 'delete' | 'get' | 'post',
    id: number | string,
    { file, user = users.owner as null | User, size }: { file?: File; size?: number; user?: null | User } = {},
  ) => {
    const headers = new Headers({ 'x-site-key': keyA })
    const data = new FormData()
    if (file) data.set('pdf', file)
    headers.set('content-length', String(size ?? file?.size ?? 0))
    const req = await createPayloadRequest({
      payload: harness.payload,
      req: { formData: async () => data, headers, routeParams: { id: String(id), slug: harness.tenantA.slug } } as never,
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
        withHooksGuards(jobsCollection({ documentsSlug: 'documents', richTextDescription: false, withOrder: true })),
        Documents,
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

    jobType = (await payload.create({ collection: 'job-types', data: { name: 'Full time', slug: 'full-time', tenant: tenantA.id }, ...system })) as Doc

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
    expect(Object.keys(byTitle['Brew draft']).slice().sort()).toEqual(['actions', 'editable', 'expiresAt', 'id', 'planId', 'publishedAt', 'rejectionReason', 'status', 'title'])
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

  it('keeps a job a member posted with the organisation, where every colleague sees and edits it, and no other organisation does @S-061', async () => {
    const posted = await form('jobs', 'post', { body: { title: 'Posted by a member' }, user: users.member })
    expect(posted.status).toBe(201)
    const id = posted.body.job.id as number

    // The job is the organisation's, not the member's.
    const stored = (await harness.payload.findByID({ collection: 'jobs', id, depth: 0, ...system })) as Doc
    expect(String(stored.organisation)).toBe(String(orgs.brew.id))
    expect(String(stored.tenant)).toBe(String(harness.tenantA.id))

    // The owner sees it in their list and can change it; the member keeps access too.
    expect((await call('jobs', { user: users.owner })).body.jobs.map((entry: Doc) => entry.id)).toContain(id)
    expect((await call('jobs', { user: users.member })).body.jobs.map((entry: Doc) => entry.id)).toContain(id)
    const edited = await form('jobs/:id', 'post', { body: { title: 'Renamed by the owner' }, id, user: users.owner })
    expect(edited.status).toBe(200)
    expect(edited.body.job.title).toBe('Renamed by the owner')
    expect((await form('jobs/:id', 'get', { id, user: users.member })).body.job.title).toBe('Renamed by the owner')

    // Another organisation sees nothing of it.
    expect((await call('jobs', { user: users.stranger })).body.jobs.map((entry: Doc) => entry.id)).not.toContain(id)
    expect((await form('jobs/:id', 'get', { id, user: users.stranger })).status).toBe(404)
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
    // Nothing but a title: the job type and a category are asked for too (S-028, S-029).
    const bare = await form('jobs', 'post', { bare: true, body: { title: 'Roaster' } })
    expect(bare.body.error.problems.map((entry: { field: string }) => entry.field).sort()).toEqual(['categories', 'jobType'])
  })

  it('refuses a category of another tenant, naming the field @S-026', async () => {
    const result = await form('jobs', 'post', { body: { categories: [categoryB.id], title: 'Wrong site' } })
    expect(result.status).toBe(400)
    expect(JSON.stringify(result.body)).toMatch(/categories/)
  })

  it('only lets the owning organisation edit its own drafts, and a live job only when the site allows it @S-026 @S-042', async () => {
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

  describe('category rules (S-028)', () => {
    const setForm = (value: Record<string, unknown> | undefined) =>
      harness.payload.update({ collection: 'tenants', data: { jobForm: value } as never, id: harness.tenantA.id, ...system })
    const setEditing = (value: boolean | undefined) =>
      harness.payload.update({ collection: 'tenants', data: { jobPublication: { editingNeedsApproval: value } } as never, id: harness.tenantA.id, ...system })

    it('rejects a job with no category by default, naming the field @S-028', async () => {
      await setForm({ categoryEditable: true, requireCategory: true })
      const result = await form('jobs', 'post', { bare: true, body: { jobType: jobType.id, title: 'No category' } })

      expect(result.status).toBe(400)
      expect(result.body.error.problems).toEqual([{ field: 'categories', message: 'Choose at least one category.' }])
      expect((await form('jobs', 'post', { body: { title: 'With category' } })).status).toBe(201)
    })

    it('accepts a job with no category when the site does not require one @S-028', async () => {
      await setForm({ requireCategory: false })
      try {
        const result = await form('jobs', 'post', { bare: true, body: { jobType: jobType.id, title: 'Optional category' } })

        expect(result.status).toBe(201)
        expect(result.body.job.categories).toEqual([])
      } finally {
        await setForm({ categoryEditable: true, requireCategory: true })
      }
    })

    it('lets a live job’s categories change by default and freezes them when the site says so @S-028 @S-042', async () => {
      const other = (await harness.payload.create({ collection: 'job-categories', data: { name: 'Hospitality', slug: 'hospitality', tenant: harness.tenantA.id }, ...system })) as Doc
      const live = await job(orgs.brew, 'Category live', { expiresAt: '2030-01-01T00:00:00.000Z', publishedAt: '2029-12-01T00:00:00.000Z', status: 'published' })
      await setEditing(false)
      try {
        await setForm({ categoryEditable: true, requireCategory: true })
        const changed = await form('jobs/:id', 'post', { body: { categories: [other.id], title: 'Category live' }, id: live.id })
        expect(changed.status).toBe(200)
        expect(changed.body.job).toMatchObject({ categories: [other.id], categoriesLocked: false })

        await setForm({ categoryEditable: false })
        const opened = await form('jobs/:id', 'get', { id: live.id })
        expect(opened.body.job).toMatchObject({ categories: [other.id], categoriesLocked: true })

        // The change of title goes through; the categories posted with it, or none at all, do not move.
        const frozen = await form('jobs/:id', 'post', { body: { categories: [category.id], title: 'Category live v2' }, id: live.id })
        expect(frozen.status).toBe(200)
        expect(frozen.body.job).toMatchObject({ categories: [other.id], title: 'Category live v2' })
        const none = await form('jobs/:id', 'post', { bare: true, body: { jobType: jobType.id, title: 'Category live v3' }, id: live.id })
        expect(none.status).toBe(200)
        expect(none.body.job.categories).toEqual([other.id])
        const doc = (await harness.payload.findByID({ collection: 'jobs', id: live.id, depth: 0, ...system })) as Doc
        expect(doc.categories).toEqual([other.id])

        // A draft is always the employer's to change.
        const draft = await form('jobs', 'post', { body: { title: 'Draft with categories' } })
        expect(draft.body.job.categoriesLocked).toBe(false)
        const moved = await form('jobs/:id', 'post', { body: { categories: [other.id], title: 'Draft with categories' }, id: draft.body.job.id })
        expect(moved.body.job.categories).toEqual([other.id])
      } finally {
        await setForm({ categoryEditable: true, requireCategory: true })
        await setEditing(true)
      }
    })
  })

  describe('job type and salary band (S-029)', () => {
    let volunteer: Doc
    let voluntaryBand: Doc
    let paidBand: Doc
    beforeAll(async () => {
      volunteer = (await harness.payload.create({ collection: 'job-types', data: { isVolunteer: true, name: 'Voluntary', slug: 'voluntary', tenant: harness.tenantA.id }, ...system })) as Doc
      voluntaryBand = (await harness.payload.create({ collection: 'salary-bands', data: { name: 'Voluntary', slug: 'voluntary', tenant: harness.tenantA.id }, ...system })) as Doc
      paidBand = (await harness.payload.create({ collection: 'salary-bands', data: { name: 'VT 50,000+', slug: 'vt-50000', tenant: harness.tenantA.id }, ...system })) as Doc
    })

    it('needs a job type @S-029', async () => {
      const result = await form('jobs', 'post', { bare: true, body: { categories: [category.id], title: 'No type' } })

      expect(result.status).toBe(400)
      expect(result.body.error.problems).toEqual([{ field: 'jobType', message: 'Choose a job type.' }])
    })

    it('gives a volunteer type the Voluntary band when none was chosen, and shows it again on resume @S-029', async () => {
      const created = await form('jobs', 'post', { body: { jobType: volunteer.id, title: 'Reef guide' } })

      expect(created.status).toBe(201)
      expect(created.body.job.salaryBand).toBe(voluntaryBand.id)
      expect((await form('jobs/:id', 'get', { id: created.body.job.id })).body.job.salaryBand).toBe(voluntaryBand.id)
    })

    it('keeps a band the employer chose, even on a volunteer type @S-029', async () => {
      const created = await form('jobs', 'post', { body: { jobType: volunteer.id, salaryBand: paidBand.id, title: 'Stipend guide' } })

      expect(created.body.job.salaryBand).toBe(paidBand.id)
    })

    it('leaves a paid type with no band unless one is chosen, and keeps the displayed salary text @S-029', async () => {
      const plain = await form('jobs', 'post', { body: { displayedSalary: 'VT 60,000 a month', title: 'Barista' } })
      expect(plain.body.job).toMatchObject({ displayedSalary: 'VT 60,000 a month', salaryBand: null })

      const chosen = await form('jobs', 'post', { body: { displayedSalary: 'VT 60,000 a month', salaryBand: paidBand.id, title: 'Barista 2' } })
      expect(chosen.body.job).toMatchObject({ displayedSalary: 'VT 60,000 a month', salaryBand: paidBand.id })
    })

    it('leaves the band empty when the site has no Voluntary band, rather than guessing @S-029', async () => {
      await harness.payload.update({ collection: 'salary-bands', data: { slug: 'volunteer-pay' }, id: voluntaryBand.id, ...system })
      try {
        const created = await form('jobs', 'post', { body: { jobType: volunteer.id, title: 'Reef guide 2' } })

        expect(created.status).toBe(201)
        expect(created.body.job.salaryBand).toBeNull()
      } finally {
        await harness.payload.update({ collection: 'salary-bands', data: { slug: 'voluntary' }, id: voluntaryBand.id, ...system })
      }
    })

    it('refuses a job type of another site as a volunteer default, and a band of another site @S-029', async () => {
      const foreignBand = (await harness.payload.create({ collection: 'salary-bands', data: { name: 'Voluntary', slug: 'voluntary', tenant: harness.tenantB.id }, ...system })) as Doc
      const result = await form('jobs', 'post', { body: { jobType: jobType.id, salaryBand: foreignBand.id, title: 'Wrong band' } })

      expect(result.status).toBe(400)
      expect(JSON.stringify(result.body)).toMatch(/salaryBand/)
    })
  })

  describe('editing a live job (S-042)', () => {
    const setEditing = (value: boolean | undefined) =>
      harness.payload.update({
        collection: 'tenants',
        data: { jobPublication: { editingNeedsApproval: value } } as never,
        id: harness.tenantA.id,
        ...system,
      })

    it('keeps the old rule by default: editable is false for a live job, and a save is a 404 @S-042', async () => {
      await setEditing(undefined)
      const list = (await call('jobs')).body.jobs as Doc[]
      expect(list.find((entry) => entry.title === 'Brew barista')!.editable).toBe(false)
      expect(list.find((entry) => entry.title === 'Brew draft')!.editable).toBe(true)
      expect((await form('jobs/:id', 'post', { body: { title: 'Changed' }, id: jobs.brewLive.id })).status).toBe(404)
      expect(((await harness.payload.findByID({ collection: 'jobs', id: jobs.brewLive.id, depth: 0, ...system })) as Doc).title).toBe('Brew barista')
    })

    it('lets the employer edit their own live job at once when editing needs no approval @S-042', async () => {
      await setEditing(false)
      try {
        const list = (await call('jobs')).body.jobs as Doc[]
        expect(list.find((entry) => entry.title === 'Brew barista')!.editable).toBe(true)
        // Expired and other organisations' jobs stay out of reach.
        expect(list.find((entry) => entry.title === 'Brew old')!.editable).toBe(false)

        const opened = await form('jobs/:id', 'get', { id: jobs.brewLive.id })
        expect(opened.body.job).toMatchObject({ status: 'published', title: 'Brew barista' })

        const saved = await form('jobs/:id', 'post', { body: { description: 'New words', title: 'Brew head barista' }, id: jobs.brewLive.id, user: users.member })
        expect(saved.status).toBe(200)
        expect(saved.body.job).toMatchObject({ status: 'published', title: 'Brew head barista' })

        const doc = (await harness.payload.findByID({ collection: 'jobs', id: jobs.brewLive.id, depth: 0, ...system })) as Doc
        expect(doc).toMatchObject({ description: 'New words', status: 'published', title: 'Brew head barista' })
        // Still live on the same dates, and still the same slug (the public URL does not move).
        expect(doc.publishedAt).toBe(jobs.brewLive.publishedAt)
        expect(doc.expiresAt).toBe(jobs.brewLive.expiresAt)
        expect(doc.slug).toBe(jobs.brewLive.slug)

        // Not the form's to set, even on a live job.
        await form('jobs/:id', 'post', { body: { status: 'expired', title: 'Brew head barista' }, id: jobs.brewLive.id })
        expect(((await harness.payload.findByID({ collection: 'jobs', id: jobs.brewLive.id, depth: 0, ...system })) as Doc).status).toBe('published')

        expect((await form('jobs/:id', 'get', { id: jobs.brewOld.id })).status).toBe(404)
        expect((await form('jobs/:id', 'post', { body: { title: 'Hijack' }, id: jobs.brewLive.id, user: users.stranger })).status).toBe(404)
        expect((await form('jobs/:id', 'post', { body: { title: 'Hijack' }, id: jobs.shopLive.id })).status).toBe(404)
        expect(((await harness.payload.findByID({ collection: 'jobs', id: jobs.shopLive.id, depth: 0, ...system })) as Doc).title).toBe('Shop assistant')
      } finally {
        await setEditing(undefined)
      }
    })

    it('refuses a live-job save during a view-as session, whatever the setting says @S-042', async () => {
      await setEditing(false)
      try {
        const viewing = { ...users.owner, _viewAs: { by: 1, expiresAt: Date.now() + 60_000, sid: 'v', tenant: harness.tenantA.id } } as unknown as User
        const blocked = await form('jobs/:id', 'post', { body: { title: 'Viewed' }, id: jobs.brewLive.id, user: viewing })
        expect(blocked.status).toBe(403)
        expect(blocked.body.error.code).toBe('view_as_blocked')
        expect(((await harness.payload.findByID({ collection: 'jobs', id: jobs.brewLive.id, depth: 0, ...system })) as Doc).title).not.toBe('Viewed')
      } finally {
        await setEditing(undefined)
      }
    })

    it('answers every one of these with no-store @S-042', async () => {
      const headers = new Headers({ 'x-site-key': keyA })
      const req = await createPayloadRequest({ payload: harness.payload, req: { headers, routeParams: { id: String(jobs.brewDraft.id), slug: harness.tenantA.slug } } as never, user: users.owner as never })
      const response = (await endpoint('jobs/:id').handler(req)) as Response
      expect(response.headers.get('cache-control')).toMatch(/no-store/)
    })
  })

  describe('previewing a job (S-035)', () => {
    it('shows the employer their own draft and live job, with only what the page renders @S-035', async () => {
      const draft = await extra('jobs/:id/preview', 'get', jobs.brewDraft.id)
      expect(draft.status).toBe(200)
      expect(draft.body.job).toMatchObject({ slug: expect.any(String), status: 'draft', title: 'Brew draft' })
      expect(draft.body.job.organisation).toEqual({ name: 'Brew', slug: expect.any(String) })
      // No tenant, plan, order, recipient or other internals.
      for (const key of ['tenant', 'plan', 'order', 'applicationsRecipient', 'views', 'viewCount']) expect(draft.body.job).not.toHaveProperty(key)

      expect((await extra('jobs/:id/preview', 'get', jobs.brewLive.id, { user: users.member })).body.job.title).toMatch(/^Brew/)
      expect((await extra('jobs/:id/preview', 'get', jobs.brewOld.id)).status).toBe(200)
    })

    it('is a 404 for another organisation, another tenant, a missing job and a signed-out caller @S-035', async () => {
      expect((await extra('jobs/:id/preview', 'get', jobs.brewDraft.id, { user: users.stranger })).status).toBe(404)
      expect((await extra('jobs/:id/preview', 'get', jobs.shopLive.id)).status).toBe(404)
      expect((await extra('jobs/:id/preview', 'get', 999999)).status).toBe(404)
      expect((await extra('jobs/:id/preview', 'get', jobs.brewDraft.id, { user: null })).status).toBe(401)
      expect((await extra('jobs/:id/preview', 'get', jobs.brewDraft.id, { user: users.seeker })).status).toBe(403)
    })

    it('is a read, so a view-as session may open it @S-035', async () => {
      const viewing = { ...users.owner, _viewAs: { by: 1, expiresAt: Date.now() + 60_000, sid: 'v', tenant: harness.tenantA.id } } as unknown as User
      expect((await extra('jobs/:id/preview', 'get', jobs.brewDraft.id, { user: viewing })).status).toBe(200)
    })
  })

  describe('the job PDF (S-034)', () => {
    const pdf = (name = 'brief.pdf', content: BlobPart = PDF_BYTES) => new File([content], name, { type: 'application/pdf' })
    let draftId: number

    beforeAll(async () => {
      draftId = ((await job(orgs.brew, 'Needs a PDF')) as Doc).id
    })

    it('attaches a PDF to the employer’s own draft and names it on the form @S-034', async () => {
      const result = await extra('jobs/:id/pdf', 'post', draftId, { file: pdf() })
      expect(result.status).toBe(200)
      expect(result.body.job.pdf.filename).toMatch(/brief.*\.pdf$/)
      const saved = (await harness.payload.findByID({ collection: 'jobs', id: draftId, depth: 1, ...system })) as Doc
      expect(saved.jobDescriptionPdf).toMatchObject({ mimeType: 'application/pdf' })
      expect(String(saved.jobDescriptionPdf.tenant?.id ?? saved.jobDescriptionPdf.tenant)).toBe(String(harness.tenantA.id))
      expect((await form('jobs/:id', 'get', { id: draftId })).body.job.pdf.filename).toMatch(/brief/)
    })

    it('replaces the PDF without leaving the old file behind, and removes it on request @S-034', async () => {
      const first = ((await harness.payload.findByID({ collection: 'jobs', id: draftId, depth: 0, ...system })) as Doc).jobDescriptionPdf
      expect((await extra('jobs/:id/pdf', 'post', draftId, { file: pdf('second.pdf') })).status).toBe(200)
      expect(await harness.payload.findByID({ collection: 'documents' as never, id: first, depth: 0, disableErrors: true, ...system })).toBeFalsy()

      const removed = await extra('jobs/:id/pdf', 'delete', draftId)
      expect(removed.status).toBe(200)
      expect(removed.body.job.pdf).toBeNull()
      expect(((await harness.payload.findByID({ collection: 'jobs', id: draftId, depth: 0, ...system })) as Doc).jobDescriptionPdf ?? null).toBeNull()
    })

    it('refuses what is not a PDF: another extension, the wrong bytes, an empty or oversized file @S-034', async () => {
      for (const attempt of [
        pdf('brief.docx'),
        pdf('brief.pdf', 'not really a pdf'),
        pdf('brief.pdf', ''),
        new File([PDF_BYTES], 'brief.html', { type: 'text/html' }),
      ]) {
        const result = await extra('jobs/:id/pdf', 'post', draftId, { file: attempt })
        expect(result.status).toBe(400)
        expect(result.body.error.code).toBe('invalid_job')
      }
      expect((await extra('jobs/:id/pdf', 'post', draftId, { file: pdf(), size: 11 * 1024 * 1024 })).status).toBe(400)
      expect(((await harness.payload.findByID({ collection: 'jobs', id: draftId, depth: 0, ...system })) as Doc).jobDescriptionPdf ?? null).toBeNull()
    })

    it('only works on the employer’s own draft: never a live job, another organisation or another tenant @S-034', async () => {
      await harness.payload.update({ collection: 'tenants', data: { jobPublication: { editingNeedsApproval: false } } as never, id: harness.tenantA.id, ...system })
      try {
        // Even when a live job can be edited, its file is only set while the job is made.
        expect((await extra('jobs/:id/pdf', 'post', jobs.brewLive.id, { file: pdf() })).status).toBe(404)
      } finally {
        await harness.payload.update({ collection: 'tenants', data: { jobPublication: { editingNeedsApproval: undefined } } as never, id: harness.tenantA.id, ...system })
      }
      expect((await extra('jobs/:id/pdf', 'post', draftId, { file: pdf(), user: users.stranger })).status).toBe(404)
      expect((await extra('jobs/:id/pdf', 'post', jobs.shopLive.id, { file: pdf() })).status).toBe(404)
      expect((await extra('jobs/:id/pdf', 'delete', jobs.brewLive.id)).status).toBe(404)
      expect((await extra('jobs/:id/pdf', 'post', draftId, { file: pdf(), user: null })).status).toBe(401)
    })

    it('refuses an upload or a removal during a view-as session @S-034', async () => {
      const viewing = { ...users.owner, _viewAs: { by: 1, expiresAt: Date.now() + 60_000, sid: 'v', tenant: harness.tenantA.id } } as unknown as User
      expect((await extra('jobs/:id/pdf', 'post', draftId, { file: pdf(), user: viewing })).body.error.code).toBe('view_as_blocked')
      expect((await extra('jobs/:id/pdf', 'delete', draftId, { user: viewing })).status).toBe(403)
      expect(((await harness.payload.findByID({ collection: 'jobs', id: draftId, depth: 0, ...system })) as Doc).jobDescriptionPdf ?? null).toBeNull()
    })
  })

  describe('who can read a job PDF (S-034)', () => {
    const doc = async (title: string, tenant: number): Promise<Doc> =>
      (await harness.payload.create({
        collection: 'documents' as never,
        data: { tenant, title } as never,
        file: { data: Buffer.from(PDF_BYTES), mimetype: 'application/pdf', name: `${title}.pdf`, size: PDF_BYTES.length },
        ...system,
      })) as unknown as Doc

    /** What a site key may read of `documents`: the override's answer, run as a query. */
    const readable = async (key: string) => {
      const headers = new Headers({ 'x-site-key': key })
      const req = await createPayloadRequest({ payload: harness.payload, req: { headers } as never, user: null as never })
      const where = await createPublicJobFilesOverride()({ accessKey: 'read', accessResult: false, req })
      const found = await harness.payload.find({ collection: 'documents' as never, limit: 100, where: where as never, ...system })

      return (found.docs as unknown as Doc[]).map((entry) => entry.title).sort()
    }

    it('lets a site key read a live job’s PDF and nothing else in documents @S-034', async () => {
      const live = await doc('live-file', harness.tenantA.id)
      const draft = await doc('draft-file', harness.tenantA.id)
      const orphan = await doc('orphan-file', harness.tenantA.id)
      const other = await doc('other-tenant-file', harness.tenantB.id)
      await harness.payload.update({ collection: 'jobs', data: { jobDescriptionPdf: live.id } as never, id: jobs.bankLive.id, ...system })
      await harness.payload.update({ collection: 'jobs', data: { jobDescriptionPdf: draft.id } as never, id: jobs.brewDraft.id, ...system })
      await harness.payload.update({ collection: 'jobs', data: { jobDescriptionPdf: other.id } as never, id: jobs.shopLive.id, ...system })
      expect(orphan.id).toBeDefined()

      // Tenant A's key: its own live job's file. Not a draft's, an unattached upload, or tenant B's.
      expect(await readable(keyA)).toEqual(['live-file'])
      expect(await readable(keyB)).toEqual(['other-tenant-file'])
    })

    it('lets an employer read the PDFs of its own organisation’s jobs and no one else’s drafts @S-138', async () => {
      const own = await doc('own-draft-file', harness.tenantA.id)
      const bankFile = await doc('bank-draft-file', harness.tenantA.id)
      const unattached = await doc('unattached-file', harness.tenantA.id)
      const bankDraft = await job(orgs.bank, 'Bank draft')
      await harness.payload.update({ collection: 'jobs', data: { jobDescriptionPdf: own.id } as never, id: jobs.brewDraft.id, ...system })
      await harness.payload.update({ collection: 'jobs', data: { jobDescriptionPdf: bankFile.id } as never, id: bankDraft.id, ...system })

      /** What `user` may read of `documents` in tenant A, with the plugin's own tenant scope. */
      const titlesFor = async (user: User, plugin: unknown) => {
        const req = await createPayloadRequest({ payload: harness.payload, req: { headers: new Headers() } as never, user: user as never })
        const where = await createPublicJobFilesOverride()({ accessKey: 'read', accessResult: plugin as never, req })
        const found = await harness.payload.find({ collection: 'documents' as never, limit: 100, where: where as never, ...system })

        return (found.docs as unknown as Doc[]).map((entry) => entry.title)
      }
      const scopeA = { tenant: { equals: harness.tenantA.id } }

      const asOwner = await titlesFor(users.owner, scopeA)
      expect(asOwner).toContain('own-draft-file')
      expect(asOwner).not.toContain('bank-draft-file')
      expect(asOwner).not.toContain('unattached-file')
      expect(await titlesFor(users.member, scopeA)).toContain('own-draft-file')
      const asStranger = await titlesFor(users.stranger, scopeA)
      expect(asStranger).toContain('bank-draft-file')
      expect(asStranger).not.toContain('own-draft-file')

      // Staff in tenant B and an employer of Brew in tenant A: all of B's files, only Brew's own in A.
      const mixed = await makeUser('mixed', [{ role: 'employer', tenant: harness.tenantA.id }, { role: 'editor', tenant: harness.tenantB.id }], { organisation: orgs.brew.id, organisationRole: 'owner' })
      const other = await doc('tenant-b-file', harness.tenantB.id)
      const asMixed = await titlesFor(mixed, { or: [scopeA, { tenant: { equals: harness.tenantB.id } }] })
      expect(asMixed).toEqual(expect.arrayContaining(['own-draft-file', other.title]))
      expect(asMixed).not.toContain('bank-draft-file')
      expect(asMixed).not.toContain('unattached-file')
      expect(unattached.id).toBeDefined()
    })

    it('leaves keyless requests and staff to the plugin, narrows an employer, and never lets a key write @S-034 @S-138', async () => {
      const override = createPublicJobFilesOverride()
      const bare = await createPayloadRequest({ payload: harness.payload, req: { headers: new Headers() } as never, user: null as never })
      expect(await override({ accessKey: 'read', accessResult: false, req: bare })).toBe(false)

      const signedIn = await createPayloadRequest({ payload: harness.payload, req: { headers: new Headers({ 'x-site-key': keyA }) } as never, user: users.owner as never })
      // An employer reads only the files of jobs it can see, and never writes (S-138).
      const employerRead = (await override({ accessKey: 'read', accessResult: { tenant: { equals: 1 } }, req: signedIn })) as { and: unknown[] }
      expect(employerRead.and[0]).toEqual({ tenant: { equals: 1 } })
      for (const accessKey of ['create', 'update', 'delete']) {
        expect(await override({ accessKey, accessResult: true, req: signedIn })).toBe(false)
      }
      const superAdmin = await createPayloadRequest({ payload: harness.payload, req: { headers: new Headers() } as never, user: { id: 99, role: 'super-admin' } as never })
      expect(await override({ accessKey: 'update', accessResult: true, req: superAdmin })).toBe(true)

      const keyed = await createPayloadRequest({ payload: harness.payload, req: { headers: new Headers({ 'x-site-key': keyA }) } as never, user: null as never })
      for (const accessKey of ['create', 'update', 'delete']) {
        expect(await override({ accessKey, accessResult: true, req: keyed })).toBe(false)
      }
      const wrong = await createPayloadRequest({ payload: harness.payload, req: { headers: new Headers({ 'x-site-key': 'not-a-key' }) } as never, user: null as never })
      expect(await override({ accessKey: 'read', accessResult: true, req: wrong })).toBe(false)
    })
  })

  it('refuses a signed-out caller, a seeker and a user with no organisation @S-026', async () => {
    expect((await form('jobs', 'post', { body: { title: 'x' }, user: null })).body.error.code).toBe('not_authenticated')
    expect((await form('jobs', 'post', { body: { title: 'x' }, user: users.seeker })).status).toBe(403)
    expect((await form('jobs', 'post', { body: { title: 'x' }, user: users.noOrg })).status).toBe(404)
    expect((await form('jobs', 'post', { body: { title: 'x' }, key: '' })).status).toBe(401)
  })

  it('shows an order the history links to, to its own organisation only @S-069', async () => {
    const order = (await harness.payload.create({
      collection: 'orders',
      data: {
        currency: 'VUV', discount: 0, jobs: [jobs.brewLive.id], organisation: orgs.brew.id, paymentMethod: 'invoice',
        paymentProvider: 'invoice', status: 'invoiced', subtotal: 3900, tax: 0, tenant: harness.tenantA.id, total: 3900,
      },
      overrideAccess: true,
    })) as Doc
    const liveTitle = ((await harness.payload.findByID({ collection: 'jobs', depth: 0, id: jobs.brewLive.id, overrideAccess: true })) as Doc).title
    const read = (user: null | User, id: number | string, tenantKey = keyA) => form('orders/:id', 'get', { id, key: tenantKey, user })

    const own = await read(users.owner, order.id)
    expect(own.status).toBe(200)
    expect(own.body.order).toMatchObject({
      currency: 'VUV', id: order.id, jobs: [{ id: jobs.brewLive.id, status: 'published', title: liveTitle }], status: 'invoiced', total: 3900,
    })
    // The member's view: no staff log, no invoice-sync references.
    expect(Object.keys(own.body.order).sort()).toEqual(['couponCode', 'createdAt', 'currency', 'discount', 'id', 'jobs', 'paymentMethod', 'status', 'subtotal', 'tax', 'total'])
    expect((await read(users.member, order.id)).status).toBe(200)

    // Another organisation, another tenant, a seeker, a signed-out visitor and a made-up id learn nothing.
    expect((await read(users.stranger, order.id)).status).toBe(404)
    expect([401, 403]).toContain((await read(users.owner, order.id, keyB)).status)
    expect((await read(users.seeker, order.id)).status).toBe(403)
    expect((await read(null, order.id)).status).toBe(401)
    expect((await read(users.owner, 999_999)).status).toBe(404)
    expect((await read(users.owner, 'nope')).status).toBe(404)

    // The history entry names the order and the job, so the page can link to both.
    const history = await call('history')
    const entry = (history.body.entries as Doc[]).find((item) => item.kind === 'order' && item.order?.id === order.id)
    expect(entry).toBeTruthy()
    const jobEntry = (history.body.entries as Doc[]).find((item) => item.kind === 'job' && item.job?.id === jobs.brewLive.id)
    expect(jobEntry?.job).toMatchObject({ id: jobs.brewLive.id, title: liveTitle })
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
