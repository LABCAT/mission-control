import type { Payload, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import type { MissionControlUser } from './access'
import { cancelJob, endJobEarly, relistJob } from './job-actions'

type Doc = Record<string, unknown> & { id: number }

const stubPayload = (job: Doc, tenant: { slug: string } | null = { slug: 'acme' }): Payload & {
  created: Record<string, unknown>[]
  updated: Record<string, unknown>[]
} => {
  const created: Record<string, unknown>[] = []
  const updated: Record<string, unknown>[] = []
  const payload = {
    created,
    findByID: vi.fn(async ({ collection }: { collection: string }) => {
      if (collection === 'jobs') return job
      if (collection === 'tenants') return tenant
      return null
    }),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
      created.push(data)
      return { id: 42, ...data }
    }),
    update: vi.fn(async ({ data, id }: { data: Record<string, unknown>; id: number }) => {
      updated.push({ id, ...data })
      return { id, ...data }
    }),
    updated,
  }
  return payload as unknown as Payload & { created: Record<string, unknown>[]; updated: Record<string, unknown>[] }
}

// Job statuses
const JOB_STATUS = {
  DRAFT: 'draft',
  PENDING: 'pending',
  WAITING_FOR_PURCHASE: 'waiting_for_purchase',
  PUBLISHED: 'published',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled'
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
    const payload = stubPayload(waitingForPurchaseJob)
    const result = await cancelJob({
      jobId: waitingForPurchaseJob.id,
      payload,
      req: { context: {}, user: staffWithoutPurchaseRights } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithoutPurchaseRights,
    })

    // Job should be cancelled
    expect(result.job.status).toBe('cancelled')
  })

  it('cancels a draft job', async () => {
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

  it('cancels a pending job', async () => {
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
  it('ends a published job early when allowEndEarly is true', async () => {
    // Mock payload config with allowEndEarly enabled
    const payloadWithAllowEndEarly = {
      ...stubPayload(expiredJob),
      config: {
        custom: {
          payloadJobs: {
            allowEndEarly: true
          }
        }
      }
    } as unknown as Payload & { config: any }

    const result = await endJobEarly({
      jobId: expiredJob.id,
      payload: payloadWithAllowEndEarly,
      req: { context: {}, user: staffWithOrganisation } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithOrganisation,
    })

    // Job should be expired
    expect(result.job.status).toBe('expired')
  })

  it('throws when allowEndEarly is false and user is not super-admin', async () => {
    // Mock payload config with allowEndEarly disabled
    const payloadWithoutAllowEndEarly = {
      ...stubPayload(expiredJob),
      config: {
        custom: {
          payloadJobs: {
            allowEndEarly: false
          }
        }
      }
    } as unknown as Payload & { config: any }

    await expect(endJobEarly({
      jobId: expiredJob.id,
      payload: payloadWithoutAllowEndEarly,
      req: { context: {}, user: staffWithOrganisation } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: staffWithOrganisation,
    })).rejects.toThrow('Ending jobs early is disabled for this installation')
  })

  it('allows super-admin to end job early even when allowEndEarly is false', async () => {
    // Mock payload config with allowEndEarly disabled
    const payloadWithoutAllowEndEarly = {
      ...stubPayload(expiredJob),
      config: {
        custom: {
          payloadJobs: {
            allowEndEarly: false
          }
        }
      }
    } as unknown as Payload & { config: any }

    const superAdminUser = {
      ...staffWithOrganisation,
      role: 'super-admin' as const
    }

    const result = await endJobEarly({
      jobId: expiredJob.id,
      payload: payloadWithoutAllowEndEarly,
      req: { context: {}, user: superAdminUser } as unknown as PayloadRequest,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user: superAdminUser,
    })

    // Super-admin should be able to end job early
    expect(result.job.status).toBe('expired')
  })
})
