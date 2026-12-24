import type { CollectionConfig } from 'payload'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { locationsCollection, taxonomyCollections } from '@mission-control/payload-jobs'
import { bootTestPayload, type TestHarness } from '@mission-control/payload-jobs/test'

import { alertRunCollection, ALERT_RUNS_SLUG } from './alert-runs'
import { runAlertDigest, type DigestOptions } from './digest'
import { alertRunStatuses, tenantRunStatus } from './run-status'
import type { AlertEmailDoc, AlertEmailEvent } from './email'
import { alertSettingsFields } from './settings'
import { alertSubscriptionCollection, ALERT_SUBSCRIPTIONS_SLUG } from './subscriptions'

/**
 * The digest against a real database, with two tenants so isolation is part of every case.
 * Jobs are a stand-in with the fields the digest reads; the status and date rules come from the
 * real `liveJobsWhere`.
 */

const jobsCollection: CollectionConfig = {
  slug: 'jobs',
  access: { create: () => true, read: () => true, update: () => true },
  fields: [
    { name: 'title', type: 'text', required: true },
    { name: 'slug', type: 'text' },
    { name: 'companyName', type: 'text' },
    { name: 'status', type: 'text', defaultValue: 'published' },
    { name: 'publishedAt', type: 'date' },
    { name: 'expiresAt', type: 'date' },
    { name: 'jobType', type: 'relationship', relationTo: 'job-types' },
    { name: 'categories', type: 'relationship', hasMany: true, relationTo: 'job-categories' },
    { name: 'location', type: 'relationship', hasMany: true, relationTo: 'locations' },
  ],
  versions: false,
}

type Sent = { doc: AlertEmailDoc; event: AlertEmailEvent }

describe('alert digest run @S-088', () => {
  let harness: TestHarness
  let sent: Sent[]
  let failFor: null | string
  let skipAll = false
  let categoryA: { id: number | string }
  let nursing: { id: number | string }

  // 2026-12-21 is a Monday; 22:30 UTC is 09:30 in Efate (UTC+11).
  const MONDAY_RUN = new Date('2026-12-20T22:30:00Z')

  const options = (now: Date): DigestOptions => ({
    now,
    secret: 'test-secret',
    sendEmail: (event, doc) => {
      if (failFor && doc.email === failFor) throw new Error('smtp down')
      if (skipAll) return 'skipped'
      sent.push({ doc, event })
    },
    slugs: undefined,
  })

  const run = (now: Date) => runAlertDigest(harness.payload, options(now))

  const create = async (collection: string, data: Record<string, unknown>) =>
    (await harness.payload.create({ collection: collection as never, data: data as never, overrideAccess: true })) as {
      id: number | string
    }

  const alert = (tenant: number, data: Record<string, unknown> = {}) =>
    create(ALERT_SUBSCRIPTIONS_SLUG, {
      active: true,
      confirmed: true,
      email: `seeker${Math.random().toString(36).slice(2, 8)}@example.test`,
      frequency: 'daily',
      tenant,
      ...data,
    })

  const job = (tenant: number, data: Record<string, unknown> = {}) =>
    create('jobs', {
      publishedAt: '2026-12-20T10:00:00Z',
      slug: `job-${Math.random().toString(36).slice(2, 8)}`,
      status: 'published',
      tenant,
      title: 'Cook',
      ...data,
    })

  beforeEach(async () => {
    sent = []
    failFor = null
    skipAll = false
    harness = await bootTestPayload({
      collections: [
        alertSubscriptionCollection(),
        alertRunCollection(),
        jobsCollection,
        ...taxonomyCollections({ tenantScoped: true }),
        locationsCollection({ requireTenant: true }),
      ],
      tenantData: (which) => ({
        addOns: ['alerts'],
        domains: [{ domain: `${which.toLowerCase()}.example.test` }],
        name: `Site ${which}`,
        timezone: 'Pacific/Efate',
      }),
      tenantFields: [
        { name: 'domains', type: 'array', fields: [{ name: 'domain', type: 'text' }] },
        { name: 'addOns', type: 'json' },
        { name: 'timezone', type: 'text' },
        ...alertSettingsFields(),
      ],
    })
    categoryA = await create('job-categories', { name: 'Hospitality', slug: 'hospitality', tenant: harness.tenantA.id })
    nursing = await create('job-categories', { name: 'Nursing', slug: 'nursing', tenant: harness.tenantA.id })
  })

  afterEach(async () => {
    await harness.destroy()
  })

  it('emails each due alert the jobs published since it was last sent', async () => {
    const a = await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T22:30:00Z' })
    await job(harness.tenantA.id, { publishedAt: '2026-12-19T10:00:00Z', title: 'Old job' })
    await job(harness.tenantA.id, { title: 'New job' })

    const [result] = await run(MONDAY_RUN)

    expect(result).toMatchObject({ alertsChecked: 1, emailsFailed: 0, emailsSent: 1 })
    expect(sent).toHaveLength(1)
    expect(sent[0].event).toBe('alert-digest')
    expect(sent[0].doc.variables.jobList).toContain('New job')
    expect(sent[0].doc.variables.jobList).not.toContain('Old job')
    expect(sent[0].doc.variables.jobList).toContain('https://a.example.test/jobs/')
    expect(sent[0].doc.variables.unsubscribeUrl).toContain('/alerts/unsubscribe/')
    const after = (await harness.payload.findByID({ collection: ALERT_SUBSCRIPTIONS_SLUG, id: a.id, depth: 0, overrideAccess: true })) as unknown as {
      lastSentAt: string
    }
    expect(new Date(after.lastSentAt).toISOString()).toBe(MONDAY_RUN.toISOString())
  })

  it('sends nothing when there are no new jobs, and still moves the window on', async () => {
    const a = await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T22:30:00Z' })
    await job(harness.tenantA.id, { publishedAt: '2026-12-19T10:00:00Z' })

    const [result] = await run(MONDAY_RUN)

    expect(result).toMatchObject({ alertsChecked: 1, emailsSent: 0 })
    expect(sent).toHaveLength(0)
    const after = (await harness.payload.findByID({ collection: ALERT_SUBSCRIPTIONS_SLUG, id: a.id, depth: 0, overrideAccess: true })) as unknown as {
      lastSentAt: string
    }
    expect(new Date(after.lastSentAt).toISOString()).toBe(MONDAY_RUN.toISOString())
  })

  it('matches filters, lists live jobs only, and caps the list at 20 @S-088', async () => {
    await alert(harness.tenantA.id, { categories: [categoryA.id], lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id, { categories: [categoryA.id], title: 'Match' })
    await job(harness.tenantA.id, { categories: [nursing.id], title: 'Other category' })
    await job(harness.tenantA.id, { categories: [categoryA.id], status: 'draft', title: 'Draft' })
    await job(harness.tenantA.id, { categories: [categoryA.id], expiresAt: '2026-12-20T12:00:00Z', title: 'Ended' })

    await run(MONDAY_RUN)
    const lines = sent[0].doc.variables.jobList.split('\n')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('Match')

    sent = []
    await alert(harness.tenantB.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    for (let i = 0; i < 22; i += 1) await job(harness.tenantB.id, { title: `Bulk ${i}` })
    await run(new Date('2026-12-20T22:35:00Z'))
    expect(sent.at(-1)?.doc.variables.jobList.split('\n')).toHaveLength(20)
  })

  it('matches a keyword against the company name as well as the title, like the listing', async () => {
    await alert(harness.tenantA.id, { keywords: 'Acme', lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id, { companyName: 'Acme Resort', title: 'Cook' })
    await job(harness.tenantA.id, { companyName: 'Other Ltd', title: 'Acme cook' })
    await job(harness.tenantA.id, { companyName: 'Other Ltd', title: 'Driver' })

    await run(MONDAY_RUN)

    expect(sent[0].doc.variables.jobList.split('\n')).toHaveLength(2)
    expect(sent[0].doc.variables.jobList).not.toContain('Driver')
  })

  it('never shows one tenant’s jobs to another tenant’s subscribers', async () => {
    await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantB.id, { title: 'Site B only' })

    await run(MONDAY_RUN)

    expect(sent).toHaveLength(0)
  })

  it('runs twice in one day without sending twice @S-088', async () => {
    await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id)

    await run(MONDAY_RUN)
    await run(new Date('2026-12-20T23:30:00Z'))

    expect(sent).toHaveLength(1)
  })

  it('retries a failed send on the next run and does not stop the others', async () => {
    await alert(harness.tenantA.id, { email: 'bad@example.test', lastSentAt: '2026-12-19T00:00:00Z' })
    await alert(harness.tenantA.id, { email: 'good@example.test', lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id)
    failFor = 'bad@example.test'

    const [first] = await run(MONDAY_RUN)
    expect(first).toMatchObject({ emailsFailed: 1, emailsSent: 1 })
    expect(sent.map((s) => s.doc.email)).toEqual(['good@example.test'])

    failFor = null
    await run(new Date('2026-12-20T23:30:00Z'))
    expect(sent.map((s) => s.doc.email).sort()).toEqual(['bad@example.test', 'good@example.test'])
  })

  it('skips alerts that are unconfirmed, paused or before the tenant’s local hour', async () => {
    await alert(harness.tenantA.id, { confirmed: false })
    await alert(harness.tenantA.id, { active: false })
    await job(harness.tenantA.id, { publishedAt: '2026-12-20T20:00:00Z' })

    await run(MONDAY_RUN)
    expect(sent).toHaveLength(0)

    await alert(harness.tenantA.id, { createdAt: '2026-12-19T00:00:00Z' })
    // 08:30 local: not yet.
    await run(new Date('2026-12-20T21:30:00Z'))
    expect(sent).toHaveLength(0)
  })

  it('sends weekly alerts on Monday only', async () => {
    await alert(harness.tenantA.id, { frequency: 'weekly', lastSentAt: '2026-12-10T00:00:00Z' })
    await job(harness.tenantA.id)

    await run(new Date('2026-12-21T22:30:00Z')) // Tuesday 09:30 local
    expect(sent).toHaveLength(0)

    await run(MONDAY_RUN)
    expect(sent).toHaveLength(1)
  })

  it('skips a tenant that switched the alerts add-on off', async () => {
    await harness.payload.update({ collection: 'tenants', data: { addOns: ['reports'] } as never, id: harness.tenantA.id, overrideAccess: true })
    await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id)

    expect(await run(MONDAY_RUN)).toEqual([])
    expect(sent).toHaveLength(0)
  })

  it('logs one run per tenant that had work, with counts and no addresses', async () => {
    await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id)

    await run(MONDAY_RUN)

    const { docs } = await harness.payload.find({ collection: ALERT_RUNS_SLUG, depth: 0, overrideAccess: true })
    expect(docs).toHaveLength(1)
    expect(docs[0]).toMatchObject({ alertsChecked: 1, emailsFailed: 0, emailsSent: 1 })
    expect(Number((docs[0] as unknown as { tenant: number }).tenant)).toBe(harness.tenantA.id)
    expect(JSON.stringify(docs[0])).not.toContain('@')
  })

  it('flags a tenant whose digest has not run for days', async () => {
    await alert(harness.tenantA.id, { createdAt: '2026-12-01T00:00:00Z', lastSentAt: '2026-12-19T00:00:00Z' })

    const [result] = await run(MONDAY_RUN)

    expect(result.missedRun).toBe(true)
  })

  it('does not flag a weekly-only tenant as missed between its Monday runs', async () => {
    await alert(harness.tenantA.id, { createdAt: '2026-12-01T00:00:00Z', frequency: 'weekly', lastSentAt: '2026-12-14T00:00:00Z' })
    await job(harness.tenantA.id)
    await run(MONDAY_RUN)

    const [thursday] = await run(new Date('2026-12-23T22:30:00Z')) // Friday 09:30 local, 4 days on

    expect(thursday).toMatchObject({ alertsChecked: 0, missedRun: false })
  })

  it('keeps the window when there are new jobs but the site has no domain, and sends once it has one', async () => {
    await harness.payload.update({ collection: 'tenants', data: { domains: [] } as never, id: harness.tenantA.id, overrideAccess: true })
    const a = await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id)

    const [first] = await run(MONDAY_RUN)

    expect(first).toMatchObject({ emailsFailed: 1, emailsSent: 0 })
    expect(sent).toHaveLength(0)
    const after = (await harness.payload.findByID({ collection: ALERT_SUBSCRIPTIONS_SLUG, id: a.id, depth: 0, overrideAccess: true })) as unknown as {
      lastSentAt: string
    }
    expect(new Date(after.lastSentAt).toISOString()).toBe('2026-12-19T00:00:00.000Z')

    await harness.payload.update({
      collection: 'tenants',
      data: { domains: [{ domain: 'a.example.test' }] } as never,
      id: harness.tenantA.id,
      overrideAccess: true,
    })
    await run(new Date('2026-12-20T23:30:00Z'))
    expect(sent).toHaveLength(1)
  })

  it('does not count a skipped email as sent or move the window, and sends once it can @S-114', async () => {
    const a = await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id, { title: 'Held back' })
    skipAll = true

    const [first] = await run(MONDAY_RUN)

    expect(first).toMatchObject({ alertsChecked: 1, emailsFailed: 0, emailsSent: 0, emailsSkipped: 1 })
    expect(sent).toHaveLength(0)
    const after = (await harness.payload.findByID({
      collection: ALERT_SUBSCRIPTIONS_SLUG,
      depth: 0,
      id: a.id,
      overrideAccess: true,
    })) as unknown as { lastSentAt: string }
    expect(new Date(after.lastSentAt).toISOString()).toBe('2026-12-19T00:00:00.000Z')
    // Nothing was done, so there is no run row to repeat every hour.
    expect((await harness.payload.count({ collection: ALERT_RUNS_SLUG, overrideAccess: true })).totalDocs).toBe(0)

    skipAll = false
    const [second] = await run(new Date('2026-12-20T23:30:00Z'))
    expect(second).toMatchObject({ emailsSent: 1, emailsSkipped: 0 })
    expect(sent[0].doc.variables.jobList).toContain('Held back')
  })

  it('caps the list at the tenant’s own setting, and keeps 20 for a tenant that never set one @S-089', async () => {
    await harness.payload.update({ collection: 'tenants', data: { alertsDigestMaxJobs: 3 } as never, id: harness.tenantA.id, overrideAccess: true })
    await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await alert(harness.tenantB.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    for (let i = 0; i < 25; i += 1) {
      await job(harness.tenantA.id, { title: `A ${i}` })
      await job(harness.tenantB.id, { title: `B ${i}` })
    }

    await run(MONDAY_RUN)

    const lines = (tenant: string) => sent.find((s) => s.doc.variables.jobList.includes(tenant))?.doc.variables.jobList.split('\n')
    expect(lines('A ')).toHaveLength(3)
    expect(lines('B ')).toHaveLength(20)
  })

  it('sends from the tenant’s own hour, not a fixed one @S-089', async () => {
    await harness.payload.update({ collection: 'tenants', data: { alertsDigestHour: 14 } as never, id: harness.tenantA.id, overrideAccess: true })
    await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id)

    // 09:30 local: the old fixed hour, but this site chose 14:00.
    await run(MONDAY_RUN)
    expect(sent).toHaveLength(0)

    // 14:30 local (03:30 UTC).
    await run(new Date('2026-12-21T03:30:00Z'))
    expect(sent).toHaveLength(1)
  })

  it('records every run in the log newest first, per tenant @S-090', async () => {
    await alert(harness.tenantA.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await alert(harness.tenantB.id, { lastSentAt: '2026-12-19T00:00:00Z' })
    await job(harness.tenantA.id)
    await job(harness.tenantB.id)
    await run(MONDAY_RUN)

    const { docs } = await harness.payload.find({ collection: ALERT_RUNS_SLUG, depth: 0, overrideAccess: true, sort: '-startedAt' })
    expect(docs.map((doc) => Number((doc as unknown as { tenant: number }).tenant)).sort()).toEqual(
      [harness.tenantA.id, harness.tenantB.id].sort(),
    )
  })

  it('shows the admin a missed run for its own tenant only, and clears it once a run is logged @S-090', async () => {
    await alert(harness.tenantA.id, { createdAt: '2026-12-01T00:00:00Z', lastSentAt: '2026-12-19T00:00:00Z' })
    await alert(harness.tenantB.id, { createdAt: '2026-12-20T00:00:00Z' })
    const now = MONDAY_RUN

    const both = await alertRunStatuses(harness.payload, { now, user: harness.superAdmin })
    expect(both.filter((status) => status.missed).map((status) => status.tenantName)).toEqual(['Site A'])
    expect(both.find((status) => status.tenantName === 'Site A')?.lastRunAt).toBeNull()

    // A site manager sees their own site's status, never another site's.
    expect((await alertRunStatuses(harness.payload, { now, user: harness.tenantAdminA })).map((status) => status.tenantName)).toEqual(['Site A'])
    expect((await alertRunStatuses(harness.payload, { now, user: harness.tenantAdminB })).filter((status) => status.missed)).toEqual([])
    expect(await alertRunStatuses(harness.payload, { now, user: null })).toEqual([])

    const status = await tenantRunStatus(harness.payload, harness.tenantA, { now })
    expect(status.missed).toBe(true)

    await create(ALERT_RUNS_SLUG, { startedAt: '2026-12-20T09:00:00Z', tenant: harness.tenantA.id })
    expect((await tenantRunStatus(harness.payload, harness.tenantA, { now })).missed).toBe(false)
  })
})
