import type { Payload, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import type { MissionControlUser } from './access'
import { relistJob } from './job-actions'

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

const expiredJob: Doc = {
  categories: [8],
  id: 5,
  organisation: 1,
  plan: 3,
  status: 'expired',
  tenant: 10,
  title: 'Nurse',
}

const staffWithOrganisation: MissionControlUser = {
  id: 7,
  organisation: 99,
  role: 'user',
  tenants: [{ role: 'tenant-admin', tenant: 10 }],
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
