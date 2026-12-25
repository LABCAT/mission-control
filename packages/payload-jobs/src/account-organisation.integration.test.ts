import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createPayloadRequest, type CollectionConfig, type Field } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { superAdminAccess, type MissionControlUser } from './access'
import { accountJobsEndpoints } from './account-jobs'
import { locationsCollection } from './collections/locations'
import { mediaOwnerFieldAccess, setMediaOwner } from './media-access'
import { organisationField, organisationRoleField, organisationsCollection } from './collections/organisations'
import { generateSiteKey } from './site-keys'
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

/** The tenant's media, as `apps/cms` has it: images with a tenant and an owning organisation (PJ-135). */
const Media: CollectionConfig = {
  slug: 'media',
  access: { read: () => true },
  fields: [
    { name: 'alt', type: 'text', required: true },
    { name: 'organisation', type: 'relationship', access: { create: mediaOwnerFieldAccess, update: mediaOwnerFieldAccess }, relationTo: 'organisations' },
  ],
  hooks: { beforeChange: [setMediaOwner] },
  upload: { mimeTypes: ['image/*'], staticDir: mkdtempSync(path.join(tmpdir(), 'mc-media-')) },
}

/** A 1x1 PNG, and the first bytes of a JPEG and a PDF for the type checks. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const userFields: Field[] = [organisationField(), organisationRoleField()]
const tenantFields: Field[] = [
  { name: 'currency', type: 'text' },
  { name: 'timezone', type: 'text' },
  { name: 'organisationPagesNeedApproval', type: 'checkbox', defaultValue: true },
]

describe('account organisation profile endpoint', () => {
  let harness: TestHarness
  const system = { overrideAccess: true } as const
  const users: Record<string, User> = {}
  const orgs: Record<string, Doc> = {}
  let keyA = ''
  let keyB = ''

  const endpoints = accountJobsEndpoints({ mediaSlug: 'media' })
  const endpoint = (method: 'get' | 'post') =>
    endpoints.find((entry) => entry.path === '/:slug/account/organisation' && entry.method === method)!

  const makeUser = async (label: string, tenants: User['tenants'], extra: Record<string, unknown> = {}): Promise<User> => {
    const doc = (await harness.payload.create({
      collection: 'users',
      data: { email: `${label}-${Math.random().toString(36).slice(2, 8)}@example.invalid`, password: 'test-password', role: 'user', tenants, ...extra },
      ...system,
    })) as Doc
    return { collection: 'users', email: doc.email, id: doc.id, role: 'user', tenants, ...extra } as User
  }

  const org = async (tenant: number, name: string, extra: Record<string, unknown> = {}): Promise<Doc> =>
    (await harness.payload.create({
      collection: 'organisations',
      data: { name, slug: `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`, tenant, ...extra },
      ...system,
    })) as Doc

  const stored = async (id: number): Promise<Doc> =>
    (await harness.payload.findByID({ collection: 'organisations', depth: 0, id, ...system })) as Doc

  const call = async (
    method: 'get' | 'post',
    { body, key = keyA, slug = harness.tenantA.slug, user = users.owner as null | User }: { body?: Record<string, unknown>; key?: string; slug?: string; user?: null | User } = {},
  ) => {
    const headers = new Headers({ 'content-type': 'application/json' })
    if (key) headers.set('x-site-key', key)
    const req = await createPayloadRequest({
      payload: harness.payload,
      req: { headers, json: async () => body ?? {}, routeParams: { slug } } as never,
      user: user as never,
    })
    const response = (await endpoint(method).handler(req)) as Response
    return { body: (await response.json()) as Record<string, any>, headers: response.headers, status: response.status }
  }

  const upload = async (
    kind: 'cover' | 'logo',
    file: File | null,
    { method = 'post', user = users.owner as null | User }: { method?: 'delete' | 'post'; user?: null | User } = {},
  ) => {
    const form = new FormData()
    if (file) form.set(kind, file)
    const headers = new Headers({ 'x-site-key': keyA, 'content-length': String(file ? file.size + 200 : 0) })
    const req = await createPayloadRequest({
      payload: harness.payload,
      req: { formData: async () => form, headers, routeParams: { slug: harness.tenantA.slug } } as never,
      user: user as never,
    })
    const found = endpoints.find((entry) => entry.path === `/:slug/account/organisation/${kind}` && entry.method === method)!
    const response = (await found.handler(req)) as Response
    return { body: (await response.json()) as Record<string, any>, status: response.status }
  }

  const mediaRow = async (id: number): Promise<Doc | null> =>
    (await harness.payload.findByID({ collection: 'media' as never, depth: 0, disableErrors: true, id, ...system })) as unknown as Doc | null

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: [Media, organisationsCollection({ mediaSlug: 'media' }), locationsCollection({ requireTenant: true })],
      globalCollections: [SiteKeys],
      tenantData: (which) => ({ currency: 'VUV', organisationPagesNeedApproval: which === 'A', timezone: 'Pacific/Efate' }),
      tenantFields,
      userFields,
    })
    const { tenantA, tenantB } = harness

    orgs.brew = await org(tenantA.id, 'Brew', { billingEmail: 'old-billing@example.invalid', type: 'business' })
    orgs.bank = await org(tenantA.id, 'Bank', { billingEmail: 'bank-billing@example.invalid' })
    orgs.shop = await org(tenantB.id, 'Shop')

    const employer = (tenant: number): User['tenants'] => [{ role: 'employer', tenant }]
    users.owner = await makeUser('owner', employer(tenantA.id), { organisation: orgs.brew.id, organisationRole: 'owner' })
    users.member = await makeUser('member', employer(tenantA.id), { organisation: orgs.brew.id, organisationRole: 'member' })
    users.stranger = await makeUser('stranger', employer(tenantA.id), { organisation: orgs.bank.id, organisationRole: 'owner' })
    users.ownerB = await makeUser('owner-b', employer(tenantB.id), { organisation: orgs.shop.id, organisationRole: 'owner' })
    users.noOrg = await makeUser('no-org', employer(tenantA.id), { organisationRole: 'owner' })
    users.seeker = await makeUser('seeker', [{ role: 'seeker', tenant: tenantA.id }], { organisation: orgs.brew.id, organisationRole: 'owner' })

    const keyForA = await generateSiteKey()
    await harness.payload.create({ collection: 'site-keys', data: { keyHash: keyForA.keyHash, label: 'A', tenant: tenantA.id }, ...system })
    keyA = keyForA.key
    const keyForB = await generateSiteKey()
    await harness.payload.create({ collection: 'site-keys', data: { keyHash: keyForB.keyHash, label: 'B', tenant: tenantB.id }, ...system })
    keyB = keyForB.key
  }, 120_000)

  afterAll(async () => {
    await harness?.destroy()
  })

  it('shows the owner their own organisation, never cached and without the staff switches @S-059', async () => {
    const result = await call('get')
    expect(result.status).toBe(200)
    expect(result.headers.get('cache-control')).toBe('no-store')
    expect(result.body.options.types.map((option: Doc) => option.value)).toContain('employer')
    expect(result.body.options.sizes[0]).toEqual({ label: '1–10 people', value: '1-10' })
    expect(result.body.organisation).toMatchObject({ billingEmail: 'old-billing@example.invalid', id: orgs.brew.id, name: 'Brew', page: 'private', type: 'business' })
    const serialised = JSON.stringify(result.body)
    for (const hidden of ['approved', 'trusted', 'possibleDuplicate', 'canPayByInvoice', 'xeroContactCode', 'tenant', 'legacyId']) {
      expect(serialised).not.toContain(`"${hidden}"`)
    }
    expect(serialised).not.toContain('bank-billing')
  })

  it('saves the profile fields, and a blank clears an optional one @S-059', async () => {
    const saved = await call('post', {
      body: {
        about: 'We roast coffee on Efate.',
        billingEmail: 'accounts@brew.example',
        name: 'Brew Co',
        phone: '+678 555 0100',
        size: '11-50',
        type: 'employer',
        website: 'https://brew.example',
        facebook: 'https://facebook.com/brew',
        instagram: '',
      },
    })
    expect(saved.status).toBe(200)
    expect(saved.body.organisation).toMatchObject({
      about: 'We roast coffee on Efate.',
      name: 'Brew Co',
      phone: '+678 555 0100',
      size: '11-50',
      type: 'employer',
      website: 'https://brew.example',
    })
    expect(saved.body.organisation.socials).toEqual({ facebook: 'https://facebook.com/brew', instagram: null, linkedin: null, x: null, youtube: null })

    const row = await stored(orgs.brew.id)
    expect(row).toMatchObject({ name: 'Brew Co', size: '11-50', type: 'employer', website: 'https://brew.example' })
    expect(row.socials.facebook).toBe('https://facebook.com/brew')
    // The page address does not move when the name does.
    expect(row.slug).toBe(orgs.brew.slug)

    const cleared = await call('post', { body: { name: 'Brew Co', phone: '', website: '' } })
    expect(cleared.body.organisation).toMatchObject({ phone: null, website: null, about: null, size: null, type: null })
  })

  it('sets and clears the billing email, which stays separate from the sign-in email @S-068', async () => {
    const set = await call('post', { body: { billingEmail: ' Accounts@Brew.Example ', name: 'Brew Co' } })
    expect(set.status).toBe(200)
    expect(set.body.organisation.billingEmail).toBe('accounts@brew.example')
    expect((await stored(orgs.brew.id)).billingEmail).toBe('accounts@brew.example')
    expect((await harness.payload.findByID({ collection: 'users', id: users.owner.id, ...system })).email).toBe(users.owner.email)

    const cleared = await call('post', { body: { billingEmail: '', name: 'Brew Co' } })
    expect(cleared.body.organisation.billingEmail).toBeNull()
    expect((await stored(orgs.brew.id)).billingEmail ?? null).toBeNull()
  })

  it('refuses a bad address or web link and writes nothing @S-068', async () => {
    await call('post', { body: { billingEmail: 'accounts@brew.example', name: 'Brew Co' } })
    const result = await call('post', { body: { billingEmail: 'not-an-email', facebook: 'javascript:alert(1)', name: '', website: 'brew.example' } })
    expect(result.status).toBe(400)
    expect(result.body.error.code).toBe('invalid_organisation')
    expect(result.body.error.problems.map((problem: Doc) => problem.field).sort()).toEqual(['billingEmail', 'name', 'socials.facebook', 'website'])
    expect((await stored(orgs.brew.id)).billingEmail).toBe('accounts@brew.example')
    expect((await call('post', { body: { name: 'Brew Co', size: 'huge', type: 'cartel' } })).status).toBe(400)
  })

  it('asks for a public page without ever switching one on @S-065', async () => {
    const asked = await call('post', {
      body: { approved: true, name: 'Brew Co', pageEnabled: true, possibleDuplicate: false, requestPublicPage: true, trusted: true },
    })
    expect(asked.status).toBe(200)
    expect(asked.body.organisation.page).toBe('requested')
    const row = await stored(orgs.brew.id)
    expect(row.listingRequested).toBe(true)
    // The page stays private until a site manager acts: none of the staff switches came through.
    expect([row.pageEnabled, row.approved, row.trusted]).toEqual([false, false, false])

    // Saving again without the box does not withdraw the request.
    const again = await call('post', { body: { name: 'Brew Co' } })
    expect(again.body.organisation.page).toBe('requested')
    expect((await stored(orgs.brew.id)).listingRequested).toBe(true)
  })

  it('lets the owner ask for review when the page is switched on but not approved @S-065', async () => {
    const waiting = await org(harness.tenantA.id, 'Waiting', { pageEnabled: true })
    const owner = await makeUser('waiting-owner', [{ role: 'employer', tenant: harness.tenantA.id }], { organisation: waiting.id, organisationRole: 'owner' })
    expect((await call('get', { user: owner })).body.organisation.page).toBe('private')

    const asked = await call('post', { body: { name: 'Waiting', requestPublicPage: true }, user: owner })
    expect(asked.body.organisation.page).toBe('requested')
    const row = await stored(waiting.id)
    expect([row.listingRequested, row.pageEnabled, row.approved]).toEqual([true, true, false])
  })

  it('reports a page live only by the tenant’s own approval rule @S-066', async () => {
    // Tenant A requires approval: switched on but not approved is still waiting.
    await harness.payload.update({ collection: 'organisations', data: { pageEnabled: true }, id: orgs.brew.id, ...system })
    expect((await call('get')).body.organisation.page).toBe('requested')
    await harness.payload.update({ collection: 'organisations', data: { approved: true }, id: orgs.brew.id, ...system })
    expect((await call('get')).body.organisation.page).toBe('live')

    // Tenant B does not require approval.
    await harness.payload.update({ collection: 'organisations', data: { pageEnabled: true }, id: orgs.shop.id, ...system })
    expect((await call('get', { key: keyB, slug: harness.tenantB.slug, user: users.ownerB })).body.organisation.page).toBe('live')
  })

  it('lets only the owner in: a colleague, a seeker, no organisation and a signed-out caller are refused @S-059', async () => {
    const before = await stored(orgs.brew.id)
    for (const user of [users.member, users.seeker]) {
      expect((await call('get', { user })).status).toBe(403)
      expect((await call('post', { body: { billingEmail: 'x@evil.example', name: 'Hacked' }, user })).status).toBe(403)
    }
    expect((await call('get', { user: users.noOrg })).status).toBe(404)
    expect((await call('post', { body: { name: 'Hacked' }, user: users.noOrg })).status).toBe(404)
    expect((await call('get', { user: null })).body.error.code).toBe('not_authenticated')
    expect((await call('post', { body: { name: 'Hacked' }, user: null })).status).toBe(401)
    expect((await call('get', { key: '' })).status).toBe(401)
    expect((await stored(orgs.brew.id)).name).toBe(before.name)
    expect((await stored(orgs.brew.id)).billingEmail).toBe(before.billingEmail)
  })

  it('only ever reads or writes the caller’s own organisation, whatever the body or site key says @S-059', async () => {
    const result = await call('post', {
      body: { id: orgs.bank.id, name: 'Brew Co', organisation: orgs.bank.id, slug: 'taken', tenant: harness.tenantB.id },
      user: users.owner,
    })
    expect(result.status).toBe(200)
    expect(result.body.organisation.id).toBe(orgs.brew.id)
    const bank = await stored(orgs.bank.id)
    expect(bank).toMatchObject({ billingEmail: 'bank-billing@example.invalid', name: 'Bank' })
    const brew = await stored(orgs.brew.id)
    expect(brew.slug).toBe(orgs.brew.slug)
    expect(String(brew.tenant?.id ?? brew.tenant)).toBe(String(harness.tenantA.id))

    // Another tenant's key or slug never reaches this organisation, nor shows its name.
    for (const attempt of [{ key: keyB, slug: harness.tenantB.slug }, { key: keyB, slug: harness.tenantA.slug }, { key: keyA, slug: harness.tenantB.slug }]) {
      const refused = await call('get', attempt)
      expect([401, 403, 404]).toContain(refused.status)
      expect(JSON.stringify(refused.body)).not.toContain('Brew')
    }
    const bankOwner = await call('get', { user: users.stranger })
    expect(bankOwner.body.organisation.name).toBe('Bank')
    expect(JSON.stringify(bankOwner.body)).not.toContain('old-billing')
  })

  it('refuses to change the profile during a view-as session but still shows it @S-059', async () => {
    const viewing = { ...users.owner, _viewAs: { by: 1, expiresAt: Date.now() + 60_000, sid: 'v', tenant: harness.tenantA.id } } as unknown as User
    const before = await stored(orgs.brew.id)

    const blocked = await call('post', { body: { billingEmail: 'viewer@example.invalid', name: 'Changed while viewing', requestPublicPage: true }, user: viewing })
    expect(blocked.status).toBe(403)
    expect(blocked.body.error.code).toBe('view_as_blocked')

    const after = await stored(orgs.brew.id)
    expect({ billingEmail: after.billingEmail, name: after.name, updatedAt: after.updatedAt }).toEqual({ billingEmail: before.billingEmail, name: before.name, updatedAt: before.updatedAt })
    expect((await call('get', { user: viewing })).status).toBe(200)
  })

  it('lets the owner upload a logo and a cover that their organisation owns, and shows them @S-059', async () => {
    const logo = await upload('logo', new File([PNG], 'brew logo.png', { type: 'image/png' }))
    expect(logo.status).toBe(200)
    expect(logo.body.organisation.logo.url).toContain('/api/media/file/')

    const row = await stored(orgs.brew.id)
    const file = await mediaRow(row.logo)
    expect(file).toMatchObject({ alt: 'Brew Co logo', mimeType: 'image/png' })
    // Owned by the caller's own organisation and tenant, whatever the request said (PJ-135).
    expect(String(file!.organisation)).toBe(String(orgs.brew.id))
    expect(String(file!.tenant)).toBe(String(harness.tenantA.id))

    const cover = await upload('cover', new File([PNG], 'cover.png', { type: 'image/png' }))
    expect(cover.status).toBe(200)
    const shown = await call('get')
    expect(shown.body.organisation.logo.url).toBe(logo.body.organisation.logo.url)
    expect(shown.body.organisation.cover.url).toBe(cover.body.organisation.cover.url)
  })

  it('replaces a logo by deleting the owned file it replaces, and leaves one it does not own @S-059', async () => {
    const before = (await stored(orgs.brew.id)).logo as number
    const replaced = await upload('logo', new File([PNG], 'second.png', { type: 'image/png' }))
    expect(replaced.status).toBe(200)
    expect(await mediaRow(before)).toBeFalsy()
    const current = (await stored(orgs.brew.id)).logo as number
    expect(current).not.toBe(before)

    // A file staff set, with no owner, is replaced on the organisation but never deleted by the owner.
    const staffFile = (await harness.payload.create({
      collection: 'media' as never,
      data: { alt: 'Staff logo', tenant: harness.tenantA.id } as never,
      file: { data: PNG, mimetype: 'image/png', name: 'staff.png', size: PNG.length },
      ...system,
    })) as unknown as Doc
    await harness.payload.update({ collection: 'organisations', data: { logo: staffFile.id } as never, id: orgs.brew.id, ...system })
    await upload('logo', new File([PNG], 'third.png', { type: 'image/png' }))
    expect(await mediaRow(staffFile.id)).toBeTruthy()
  })

  it('removes the logo, and refuses a bad file, a colleague, another organisation and a view-as session @S-059', async () => {
    const png = new File([PNG], 'ok.png', { type: 'image/png' })
    const fake = new File([Buffer.from('<svg onload="alert(1)"/>')], 'logo.png', { type: 'image/png' })
    const svg = new File([Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')], 'logo.svg', { type: 'image/svg+xml' })
    const big = new File([Buffer.alloc(5 * 1024 * 1024 + 1)], 'big.png', { type: 'image/png' })
    for (const file of [fake, svg, big]) {
      const refused = await upload('logo', file)
      expect(refused.status).toBe(400)
      expect(refused.body.error).toMatchObject({ code: 'invalid_organisation', problems: [{ field: 'logo' }] })
    }
    expect((await upload('logo', null)).status).toBe(400)

    const logoBefore = (await stored(orgs.brew.id)).logo
    for (const user of [users.member, users.seeker, null]) {
      expect([401, 403]).toContain((await upload('logo', png, { user })).status)
    }
    const viewing = { ...users.owner, _viewAs: { by: 1, expiresAt: Date.now() + 60_000, sid: 'v', tenant: harness.tenantA.id } } as unknown as User
    expect((await upload('logo', png, { user: viewing })).status).toBe(403)
    expect((await upload('logo', png, { method: 'delete', user: viewing })).status).toBe(403)
    expect((await stored(orgs.brew.id)).logo).toBe(logoBefore)

    // The other organisation's owner changes their own, never Brew's.
    const bank = await upload('logo', png, { user: users.stranger })
    expect(bank.status).toBe(200)
    expect((await stored(orgs.brew.id)).logo).toBe(logoBefore)
    expect(String((await mediaRow((await stored(orgs.bank.id)).logo))!.organisation)).toBe(String(orgs.bank.id))

    const removed = await upload('logo', null, { method: 'delete' })
    expect(removed.status).toBe(200)
    expect(removed.body.organisation.logo).toBeNull()
    expect((await stored(orgs.brew.id)).logo ?? null).toBeNull()
  })
})
