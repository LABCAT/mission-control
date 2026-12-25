import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import type { CollectionConfig, Field } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { superAdminAccess, type MissionControlUser } from './access'
import { applicationFilesCollection, applicationsCollection } from './collections/applications'
import { jobsCollection } from './collections/jobs'
import { locationsCollection } from './collections/locations'
import { organisationField, organisationRoleField, organisationsCollection } from './collections/organisations'
import { creditLedgerCollection } from './credits'
import { orderCollection } from './orders'
import { addOnCollection } from './add-ons'
import { couponCollection } from './coupons'
import { planCollection } from './plans'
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

const Documents: CollectionConfig = {
  slug: 'documents',
  fields: [{ name: 'title', type: 'text', required: true }],
  upload: { mimeTypes: ['application/pdf'], staticDir: mkdtempSync(path.join(tmpdir(), 'mc-sec-documents-')) },
  versions: false,
}

const userFields: Field[] = [organisationField(), organisationRoleField()]

/** PJ-144: access rules the public site relies on, exercised as the signed-in callers they affect. */
describe('security review: collection access @S-401', () => {
  let harness: TestHarness
  const system = { overrideAccess: true } as const
  const users: Record<string, User> = {}
  const orgs: Record<string, Doc> = {}
  let category: Doc

  const makeUser = async (label: string, tenants: User['tenants'], extra: Record<string, unknown> = {}): Promise<User> => {
    const doc = (await harness.payload.create({
      collection: 'users',
      data: { email: `${label}-${Math.random().toString(36).slice(2, 8)}@example.invalid`, password: 'test-password', role: 'user', tenants, ...extra },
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
  const job = async (organisation: Doc, title: string): Promise<Doc> =>
    (await harness.payload.create({
      collection: 'jobs',
      data: { categories: [category.id], organisation: organisation.id, status: 'draft', tenant: organisation.tenant, title },
      ...system,
    })) as Doc

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: [
        jobsCollection({ documentsSlug: 'documents', richTextDescription: false, withOrder: true }),
        Documents,
        organisationsCollection({ mediaSlug: null }),
        locationsCollection({ requireTenant: true }),
        planCollection(),
        addOnCollection(),
        couponCollection(),
        orderCollection(),
        creditLedgerCollection(),
        applicationsCollection({ tenantScoped: true }),
        applicationFilesCollection({ tenantScoped: true }),
        ...taxonomyCollections({ tenantScoped: true }),
      ],
      globalCollections: [SiteKeys],
      userFields,
    })
    const { tenantA, tenantB } = harness
    orgs.brew = await org(tenantA.id, 'Brew')
    orgs.bank = await org(tenantA.id, 'Bank')
    orgs.shop = await org(tenantB.id, 'Shop')
    category = (await harness.payload.create({
      collection: 'job-categories',
      data: { name: 'General', slug: 'general', tenant: tenantA.id },
      ...system,
    })) as Doc
    const employer = (tenant: number): User['tenants'] => [{ role: 'employer', tenant }]
    users.brew = await makeUser('brew', employer(tenantA.id), { organisation: orgs.brew.id, organisationRole: 'owner' })
    users.bank = await makeUser('bank', employer(tenantA.id), { organisation: orgs.bank.id, organisationRole: 'owner' })
  })

  afterAll(async () => {
    await harness?.destroy()
  })

  it('does not let an employer move their job to another organisation', async () => {
    const mine = await job(orgs.brew, 'Mine')

    await expect(
      harness.payload.update({
        collection: 'jobs',
        data: { organisation: orgs.bank.id } as never,
        depth: 0,
        id: mine.id,
        overrideAccess: false,
        user: users.brew as never,
      }),
    ).rejects.toThrow()

    const stored = (await harness.payload.findByID({ collection: 'jobs', depth: 0, id: mine.id, ...system })) as Doc
    expect(String(stored.organisation)).toBe(String(orgs.brew.id))
  })

  it("keeps another organisation's jobs out of an employer's reads", async () => {
    await job(orgs.bank, 'Theirs')
    const found = await harness.payload.find({
      collection: 'jobs',
      depth: 0,
      overrideAccess: false,
      pagination: false,
      user: users.brew as never,
    })

    expect(found.docs.every((doc) => String(doc.organisation) === String(orgs.brew.id))).toBe(true)
  })
})
