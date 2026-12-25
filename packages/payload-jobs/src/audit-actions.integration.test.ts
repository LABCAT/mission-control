import { createPayloadRequest, type CollectionConfig, type Field } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { MissionControlUser } from './access'
import { addOnCollection } from './add-ons'
import { approveJob, rejectJob } from './approval'
import { AUDIT_ACTIONS, withAuditedDeletes, withAuditedRoleChanges } from './audit-actions'
import { AUDIT_LOG_SLUG, auditLogCollection } from './audit-log'
import { jobsCollection } from './collections/jobs'
import { organisationField, organisationsCollection } from './collections/organisations'
import { locationsCollection } from './collections/locations'
import { auditMarkPaid } from './audit-actions'
import { orderCollection } from './orders'
import { planCollection } from './plans'
import { tenantPublicationField } from './publication-settings'
import { DEFAULT_PAYLOAD_JOBS_SLUGS } from './slugs'
import { taxonomyCollections } from './taxonomies'
import { bootTestPayload, type TestHarness } from './test'

const tenantFields: Field[] = [{ name: 'currency', type: 'text' }, tenantPublicationField()]
const tenantData = (which: 'A' | 'B') => ({ currency: which === 'A' ? 'VUV' : 'NZD' })

const collections = (): CollectionConfig[] => [
  {
    ...orderCollection({ couponsEnabled: false }),
    hooks: { afterChange: [auditMarkPaid] },
  },
  withAuditedDeletes(jobsCollection({ richTextDescription: false, withOrder: true }), AUDIT_ACTIONS.jobDelete),
  withAuditedDeletes(organisationsCollection({ mediaSlug: null }), AUDIT_ACTIONS.organisationDelete),
  planCollection(),
  addOnCollection(),
  locationsCollection({ requireTenant: true }),
  ...taxonomyCollections({ tenantScoped: true }),
]

type Doc = Record<string, any> & { id: number }
type AuditRow = { action: string; actorID: string; detail: Record<string, any>; targetID?: string; tenantID?: string }

describe('audit log breadth (S-122)', () => {
  let harness: TestHarness
  const system = { overrideAccess: true } as const

  const rows = async (): Promise<AuditRow[]> =>
    (
      await harness.payload.find({
        collection: AUDIT_LOG_SLUG as never,
        overrideAccess: true,
        pagination: false,
        sort: 'createdAt',
      })
    ).docs as unknown as AuditRow[]
  const rowsFor = async (action: string, targetID: number | string) =>
    (await rows()).filter((row) => row.action === action && row.targetID === String(targetID))

  const makeUser = async (label: string, tenants: { role: string; tenant: number }[], role = 'user') => {
    const doc = (await harness.payload.create({
      collection: 'users',
      data: {
        email: `${label}-${Math.random().toString(36).slice(2, 8)}@example.invalid`,
        password: 'test-password',
        role,
        tenants,
      } as never,
      ...system,
    })) as Doc
    return { collection: 'users', email: doc.email, id: doc.id, role, tenants } as MissionControlUser & { email: string; id: number }
  }

  const org = async (tenant: number) =>
    (await harness.payload.create({
      collection: 'organisations',
      data: { name: 'Org', slug: `org-${Math.random().toString(36).slice(2, 8)}`, tenant },
      ...system,
    })) as Doc

  const order = async (tenant: number, organisation: number, status = 'invoiced') =>
    (await harness.payload.create({
      collection: 'orders',
      data: {
        currency: 'VUV',
        discount: 0,
        organisation,
        paymentMethod: 'invoice',
        paymentProvider: 'invoice',
        status,
        subtotal: 5000,
        tax: 0,
        tenant,
        total: 5000,
      } as never,
      ...system,
    })) as Doc

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: collections(),
      globalCollections: [auditLogCollection()],
      tenantData,
      tenantFields,
      userFields: [organisationField()],
      wrapUsers: withAuditedRoleChanges,
    })
  }, 120_000)

  afterAll(async () => {
    if (harness) await harness.destroy()
  })

  it('records who approved a job, on which site, and nothing else @S-122', async () => {
    const tenant = harness.tenantA.id
    const organisation = await org(tenant)
    const plan = (await harness.payload.create({
      collection: 'plans',
      data: { durationDays: 30, jobCredits: 1, key: 'regular', name: 'Regular', price: 5000, tenant },
      ...system,
    })) as Doc
    const paying = await order(tenant, organisation.id)
    const job = (await harness.payload.create({
      collection: 'jobs',
      data: { order: paying.id, organisation: organisation.id, plan: plan.id, status: 'pending', tenant, title: 'Secret title' },
      ...system,
    })) as Doc

    const manager = harness.tenantAdminA
    const req = await createPayloadRequest({ payload: harness.payload, user: manager as never })
    const result = await approveJob({
      jobId: job.id,
      payload: harness.payload,
      req,
      slugs: DEFAULT_PAYLOAD_JOBS_SLUGS,
      tenantID: tenant,
      user: manager as never,
    })
    expect(result.changed).toBe(true)

    const [entry] = await rowsFor(AUDIT_ACTIONS.jobApprove, job.id)
    expect(entry).toMatchObject({ actorID: String(manager.id), tenantID: String(tenant) })
    expect(entry.detail).toEqual({ organisationTrusted: false })

    // Approving again changes nothing, so it records nothing more.
    await approveJob({ jobId: job.id, payload: harness.payload, req, slugs: DEFAULT_PAYLOAD_JOBS_SLUGS, tenantID: tenant, user: manager as never })
    expect(await rowsFor(AUDIT_ACTIONS.jobApprove, job.id)).toHaveLength(1)
  })

  it('records a job rejection with who did it, and not the reason @S-122 @S-116', async () => {
    const tenant = harness.tenantA.id
    const organisation = await org(tenant)
    const plan = (await harness.payload.create({
      collection: 'plans',
      data: { durationDays: 30, jobCredits: 1, key: 'regular-reject', name: 'Regular', price: 5000, tenant },
      ...system,
    })) as Doc
    const paying = await order(tenant, organisation.id)
    const job = (await harness.payload.create({
      collection: 'jobs',
      data: { order: paying.id, organisation: organisation.id, plan: plan.id, status: 'pending', tenant, title: 'Needs work' },
      ...system,
    })) as Doc
    const manager = harness.tenantAdminA
    const req = await createPayloadRequest({ payload: harness.payload, user: manager as never })
    const reject = (reason: string) =>
      rejectJob({ jobId: job.id, payload: harness.payload, reason, req, slugs: DEFAULT_PAYLOAD_JOBS_SLUGS, tenantID: tenant, user: manager as never })

    // A refused rejection (no reason) records nothing.
    await expect(reject(' ')).rejects.toBeTruthy()
    expect(await rowsFor(AUDIT_ACTIONS.jobReject, job.id)).toHaveLength(0)

    await reject('Salary missing')
    const [entry] = await rowsFor(AUDIT_ACTIONS.jobReject, job.id)
    expect(entry).toMatchObject({ actorID: String(manager.id), tenantID: String(tenant) })
    expect(entry.detail).toEqual({ reasonLength: 14 })
    expect(JSON.stringify(entry)).not.toContain('Salary missing')
  })

  it('records a role or membership change by staff, and no secrets @S-122', async () => {
    const target = await makeUser('promoted', [{ role: 'seeker', tenant: harness.tenantA.id }])

    await harness.payload.update({
      collection: 'users',
      data: { tenants: [{ role: 'editor', tenant: harness.tenantA.id }] } as never,
      id: target.id,
      overrideAccess: true,
      user: harness.superAdmin as never,
    })

    const [entry] = await rowsFor(AUDIT_ACTIONS.userRoleChange, target.id)
    expect(entry.actorID).toBe(String(harness.superAdmin.id))
    expect(entry.detail).toEqual({
      after: { memberships: [{ role: 'editor', tenant: harness.tenantA.id }], role: 'user' },
      before: { memberships: [{ role: 'seeker', tenant: harness.tenantA.id }], role: 'user' },
    })
    // Ids and role names only: no email, no password, no hash.
    expect(JSON.stringify(entry.detail)).not.toMatch(/example\.invalid|password|hash|salt|token/i)

    // An edit that changes no role, a change by the person themselves, and system code are not logged.
    await harness.payload.update({ collection: 'users', data: { tenants: [{ role: 'editor', tenant: harness.tenantA.id }] } as never, id: target.id, overrideAccess: true, user: harness.superAdmin as never })
    await harness.payload.update({ collection: 'users', data: { role: 'super-admin' } as never, id: target.id, ...system })
    const seeker = await makeUser('self', [{ role: 'seeker', tenant: harness.tenantA.id }])
    await harness.payload.update({ collection: 'users', data: { tenants: [{ role: 'employer', tenant: harness.tenantA.id }] } as never, id: seeker.id, overrideAccess: true, user: seeker as never })
    expect(await rowsFor(AUDIT_ACTIONS.userRoleChange, target.id)).toHaveLength(1)
    expect(await rowsFor(AUDIT_ACTIONS.userRoleChange, seeker.id)).toHaveLength(0)
  })

  it('records a job and an organisation delete by staff, with their site @S-122', async () => {
    const tenant = harness.tenantA.id
    const organisation = await org(tenant)
    const job = (await harness.payload.create({
      collection: 'jobs',
      data: { organisation: organisation.id, tenant, title: 'Gone' },
      ...system,
    })) as Doc

    await harness.payload.delete({ collection: 'jobs', id: job.id, overrideAccess: true, user: harness.tenantAdminA as never })
    await harness.payload.delete({ collection: 'organisations', id: organisation.id, overrideAccess: true, user: harness.superAdmin as never })

    expect(await rowsFor(AUDIT_ACTIONS.jobDelete, job.id)).toEqual([
      expect.objectContaining({ actorID: String(harness.tenantAdminA.id), detail: { collection: 'jobs' }, tenantID: String(tenant) }),
    ])
    expect(await rowsFor(AUDIT_ACTIONS.organisationDelete, organisation.id)).toEqual([
      expect.objectContaining({ actorID: String(harness.superAdmin.id), tenantID: String(tenant) }),
    ])
  })

  it('records a site manager marking an order paid, but not a system payment @S-122', async () => {
    const tenant = harness.tenantA.id
    const organisation = await org(tenant)
    const byManager = await order(tenant, organisation.id)
    const bySync = await order(tenant, organisation.id)

    await harness.payload.update({ collection: 'orders', data: { status: 'paid' } as never, id: byManager.id, overrideAccess: true, user: harness.tenantAdminA as never })
    await harness.payload.update({ collection: 'orders', context: { orderSystem: true }, data: { status: 'paid' } as never, id: bySync.id, ...system })

    expect(await rowsFor(AUDIT_ACTIONS.orderMarkPaid, byManager.id)).toEqual([
      expect.objectContaining({
        actorID: String(harness.tenantAdminA.id),
        detail: { from: 'invoiced', to: 'paid' },
        tenantID: String(tenant),
      }),
    ])
    expect(await rowsFor(AUDIT_ACTIONS.orderMarkPaid, bySync.id)).toHaveLength(0)
  })

  it('stays append only and readable by super admins only @S-122', async () => {
    const [row] = await rows()
    expect(row).toBeDefined()
    const id = (row as unknown as Doc).id

    await expect(
      harness.payload.update({ collection: AUDIT_LOG_SLUG as never, data: { action: 'edited' } as never, id, ...system }),
    ).rejects.toThrow()
    await expect(harness.payload.delete({ collection: AUDIT_LOG_SLUG as never, id, ...system })).rejects.toThrow()

    const readAs = (user: unknown) =>
      harness.payload.find({ collection: AUDIT_LOG_SLUG as never, overrideAccess: false, user: user as never })
    await expect(readAs(harness.tenantAdminA)).rejects.toThrow()
    expect((await readAs(harness.superAdmin)).docs.length).toBeGreaterThan(0)
  })
})
