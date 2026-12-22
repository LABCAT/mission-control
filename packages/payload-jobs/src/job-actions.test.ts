import type { Payload, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import type { MissionControlUser } from './access'
import { cancelJob, endJobEarly, relistJob } from './job-actions'

type Doc = Record<string, unknown> & { id: number }

const stubPayload = (
  job: Doc,
  tenant: { slug: string } | null = { slug: 'acme' },
  extras: { allowEndEarly?: boolean; order?: Doc } = {},
): Payload & {
  created: Record<string, unknown>[]
  updated: Record<string, unknown>[]
} => {
  const created: Record<string, unknown>[] = []
  const updated: Record<string, unknown>[] = []
  const store: Record<string, Doc | undefined> = { jobs: { ...job }, orders: extras.order && { ...extras.order } }
  const payload = {
    config: { custom: { payloadJobs: { tenancy: 'multi' } } },
    created,
    findByID: vi.fn(async ({ collection }: { collection: string }) => {
      if (collection === 'tenants') {
        return tenant && extras.allowEndEarly !== undefined
          ? { ...tenant, jobPublication: { allowEndEarly: extras.allowEndEarly } }
          : tenant
      }
      return store[collection] ?? null
    }),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      created.push(data)
      return { id: 42, ...data }
    }),
    // Updates mutate the stored doc, so a status change is visible to the next read.
    update: vi.fn(async ({ collection, data, id }: { collection: string; data: Record<string, unknown>; id: number }) => {
      updated.push({ collection, id, ...data })
      const next = { ...(store[collection] ?? { id }), ...data } as Doc
      store[collection] = next
      return next
    }),
    updated,
  }
  return payload as unknown as Payload & { created: Record<string, unknown>[]; updated: Record<string, unknown>[] }
}

const expiredJob: Doc = {
  categories: [8],
  id: 5,
  organisation: 1,
  plan: 3,
  status: 'expired',
  tenant: 10,
  title: 'Nurse'
}

const staffWithOrganisation: MissionControlUser = {
  id: 7,
  organisation: 99,
  role: 'user',
  tenants: [{ role: 'tenant-admin', tenant: 10 }]
}

// A job in waiting_for_purchase status with an order
const waitingForPurchaseJob: Doc = {
  categories: [8],
  id: 6,
  organisation: 1,
  plan: 3,
  status: 'waiting_for_purchase',
  tenant: 10,
  title: 'Waiting Job',
  order: 100  // linked order ID
}

const publishedJob: Doc = { ...expiredJob, id: 7, status: 'published' }
const heldOrder: Doc = { id: 100, organisation: 1, status: 'waiting_for_purchase', tenant: 10 }

const staffWithoutPurchaseRights: MissionControlUser = {
  id: 8,
  organisation: 1,
  role: 'user',
  tenants: [{ role: 'tenant-admin', tenant: 10 }],
  // No purchase rights - cannot cancel waiting_for_purchase jobs
}

describe('relistJob', () => {
  it('lets a tenant-admin with their own organisation relist another organisation’s job @S-043 @S-044', async () => {
    const payload = stubPayload(expiredJob)
    const result = await relistJob({
      jobId: expiredJob.id,
      payload,
      req: { context: {}, user: staffWithOrganisation } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithOrganisation,
    })

    expect(result.job).toMatchObject({ status: 'draft', organisation: 1, plan: 3, title: 'Nurse' })
    expect(result.checkoutUrl).toBe('/api/tenants/acme/account/checkout')
  })

  it('returns the new duplicate id in the single-tenant checkout URL @S-043', async () => {
    const job: Doc = { ...expiredJob, tenant: undefined }
    const payload = stubPayload(job, null)
    const result = await relistJob({
      jobId: job.id,
      payload,
      req: { context: {}, user: staffWithOrganisation } as unknown as PayloadRequest,
      tenantScoped: false,
      tenantsSlug: 'tenants',
      user: staffWithOrganisation,
    })

    expect(result.job.id).toBe(42)
    expect(result.checkoutUrl).toBe('/api/jobs/42/checkout')
    expect(result.checkoutInput).toEqual({ jobId: 42, planId: 3 })
  })
})

describe('cancelJob', () => {
  it('cancels a waiting_for_purchase job and its linked order @S-044', async () => {
    const payload = stubPayload(waitingForPurchaseJob, undefined, { order: heldOrder })
    const result = await cancelJob({
      jobId: waitingForPurchaseJob.id,
      payload,
      req: { context: {}, user: staffWithoutPurchaseRights } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithoutPurchaseRights,
    })

    expect(result.job.status).toBe('cancelled')
    expect(payload.updated).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ collection: 'orders', id: 100, status: 'cancelled' }),
        expect.objectContaining({ collection: 'jobs', id: 6, status: 'cancelled' }),
      ]),
    )
  })

  it('refuses a held job that moved on and leaves its order open @S-044', async () => {
    const payload = stubPayload({ ...waitingForPurchaseJob, status: 'published' }, undefined, { order: heldOrder })
    await expect(cancelJob({
      jobId: waitingForPurchaseJob.id,
      payload,
      req: { context: {}, user: staffWithoutPurchaseRights } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithoutPurchaseRights,
    })).rejects.toMatchObject({ code: 'invalid_status' })
    expect(payload.updated).toEqual([])
  })

  it('cancels a draft job @S-044', async () => {
    const draftJob: Doc = {
      ...waitingForPurchaseJob,
      status: 'draft',
      id: 7,
      order: undefined
    }
    const payload = stubPayload(draftJob)
    const result = await cancelJob({
      jobId: draftJob.id,
      payload,
      req: { context: {}, user: staffWithoutPurchaseRights } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithoutPurchaseRights,
    })

    // Draft job should be cancelled
    expect(result.job.status).toBe('cancelled')
  })

  it('cancels a pending job @S-044', async () => {
    const pendingJob: Doc = {
      ...waitingForPurchaseJob,
      status: 'pending',
      id: 8,
      order: undefined
    }
    const payload = stubPayload(pendingJob)
    const result = await cancelJob({
      jobId: pendingJob.id,
      payload,
      req: { context: {}, user: staffWithoutPurchaseRights } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithoutPurchaseRights,
    })

    // Pending job should be cancelled
    expect(result.job.status).toBe('cancelled')
  })
})

describe('endJobEarly', () => {
  const run = (payload: Payload, user: MissionControlUser) =>
    endJobEarly({
      jobId: publishedJob.id,
      payload,
      req: { context: {}, payload, user } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user,
    })

  it('ends a published job early by default, when the tenant never set it @S-044', async () => {
    const result = await run(stubPayload(publishedJob), staffWithOrganisation)
    expect(result.job.status).toBe('expired')
  })

  it('ends a published job early when the tenant allows it @S-044', async () => {
    const result = await run(stubPayload(publishedJob, undefined, { allowEndEarly: true }), staffWithOrganisation)
    expect(result.job.status).toBe('expired')
  })

  it('refuses a non-super-admin when the tenant switches it off @S-044', async () => {
    await expect(run(stubPayload(publishedJob, undefined, { allowEndEarly: false }), staffWithOrganisation)).rejects.toMatchObject({
      code: 'end_early_disabled',
      status: 403,
    })
  })

  it('answers a stranger with not-found, not the setting, when the tenant switches it off @S-044', async () => {
    const stranger: MissionControlUser = { id: 9, organisation: 55, role: 'user', tenants: [] }
    await expect(run(stubPayload(publishedJob, undefined, { allowEndEarly: false }), stranger)).rejects.toMatchObject({
      code: 'not_found',
      status: 404,
    })
  })

  it('allows super-admin to end job early even when the tenant switches it off @S-044', async () => {
    const superAdminUser = { ...staffWithOrganisation, role: 'super-admin' as const }
    const result = await run(stubPayload(publishedJob, undefined, { allowEndEarly: false }), superAdminUser)
    expect(result.job.status).toBe('expired')
  })

  it('rejects instead of throwing synchronously @S-044', async () => {
    let pending: Promise<unknown> | undefined
    expect(() => {
      pending = run(stubPayload(publishedJob, undefined, { allowEndEarly: false }), staffWithOrganisation)
    }).not.toThrow()
    await expect(pending).rejects.toBeInstanceOf(Error)
  })
})

describe('job actions during a view-as session @S-160', () => {
  const viewing = {
    ...staffWithOrganisation,
    _viewAs: { by: 1, expiresAt: Date.now() + 60_000, sid: 's1', tenant: 10 },
  } as unknown as MissionControlUser

  it.each([
    ['end-early', endJobEarly, publishedJob],
    ['cancel', cancelJob, publishedJob],
    ['relist', relistJob, expiredJob],
  ] as const)('refuses %s and changes nothing', async (_name, action, job) => {
    const payload = stubPayload(job)
    ;(payload as unknown as { logger: unknown }).logger = { error: vi.fn() }
    await expect(
      action({
        jobId: job.id,
        payload,
        req: { context: {}, payload, user: viewing } as unknown as PayloadRequest,
        tenantScoped: true,
        tenantsSlug: 'tenants',
        user: viewing,
      }),
    ).rejects.toMatchObject({ code: 'view_as_blocked', status: 403 })

    // The job is untouched, no draft is made, and the one write is the audit row for the attempt.
    expect(payload.updated).toEqual([])
    expect(payload.created).toEqual([expect.objectContaining({ action: 'view-as.blocked' })])
  })
})
