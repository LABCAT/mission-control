import { describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_REMINDER_DAYS,
  EXPIRE_JOBS_TASK,
  expireJobsTask,
  parseReminderDays,
  reminderDue,
  reminderRetry,
  reminderStart,
} from './expiry'
import { endOfLocalDay } from './local-time'

const HOUR = 60 * 60 * 1000

describe('parseReminderDays @S-244', () => {
  it('defaults to 5 and 1, the legacy lead times', () => {
    expect(parseReminderDays(undefined)).toEqual([5, 1])
    expect(parseReminderDays('')).toEqual([5, 1])
    expect([...DEFAULT_REMINDER_DAYS]).toEqual([5, 1])
  })

  it('reads a list, largest first, without duplicates', () => {
    expect(parseReminderDays('1, 7 ,3;7')).toEqual([7, 3, 1])
  })

  it('turns reminders off with 0, and ignores a malformed list', () => {
    expect(parseReminderDays('0')).toEqual([])
    expect(parseReminderDays('five')).toEqual([5, 1])
    expect(parseReminderDays('-1')).toEqual([5, 1])
    expect(parseReminderDays('999')).toEqual([5, 1])
  })
})

describe('reminderDue @S-244', () => {
  // A job closing at the end of 20 Nov in Port Vila (UTC+11, no DST).
  const tz = 'Pacific/Efate'
  const expiresAt = endOfLocalDay('2026-11-20', tz)
  const startOf = (days: number) => reminderStart(Date.parse(expiresAt), days, tz)
  const base = { expiresAt, leads: [5, 1], publishedAt: '2026-10-01T00:00:00.000Z', sentAt: [] as number[], timeZone: tz }

  it('starts a lead at the beginning of the local day, to the millisecond', () => {
    expect(new Date(startOf(1)).toISOString()).toBe('2026-11-18T13:00:00.000Z') // 19 Nov 00:00 +11
    expect(reminderDue({ ...base, now: new Date(startOf(1) - 1) })).toBe(5)
    expect(reminderDue({ ...base, now: new Date(startOf(1)) })).toBe(1)
  })

  it('sends nothing before the first lead, and nothing for a closed job', () => {
    expect(reminderDue({ ...base, now: new Date(startOf(5) - 1) })).toBeNull()
    expect(reminderDue({ ...base, now: new Date(Date.parse(expiresAt) + 1) })).toBeNull()
  })

  it('sends each lead once: a logged send at or after its start counts', () => {
    const at5 = startOf(5) + HOUR
    expect(reminderDue({ ...base, now: new Date(at5 + HOUR), sentAt: [at5] })).toBeNull()
    // The 5-day row does not cover the 1-day lead.
    expect(reminderDue({ ...base, now: new Date(startOf(1) + HOUR), sentAt: [at5] })).toBe(1)
    expect(reminderDue({ ...base, now: new Date(startOf(1) + 2 * HOUR), sentAt: [at5, startOf(1) + HOUR] })).toBeNull()
  })

  it('sends only the most imminent lead after an outage, not the backlog', () => {
    expect(reminderDue({ ...base, now: new Date(startOf(1) + 10 * HOUR) })).toBe(1)
  })

  it('skips a lead that started before the job was published', () => {
    const publishedAt = new Date(startOf(5) + 3 * HOUR).toISOString()
    expect(reminderDue({ ...base, now: new Date(startOf(5) + 4 * HOUR), publishedAt })).toBeNull()
    expect(reminderDue({ ...base, now: new Date(startOf(1)), publishedAt })).toBe(1)
  })

  it('a relisted job (new expiry) gets its reminders again', () => {
    const later = endOfLocalDay('2026-12-20', tz)
    const sentBefore = [startOf(1) + HOUR]
    expect(
      reminderDue({ ...base, expiresAt: later, now: new Date(reminderStart(Date.parse(later), 1, tz)), sentAt: sentBefore }),
    ).toBe(1)
  })

  it('counts days in the local calendar across a daylight-saving change', () => {
    // New Zealand ends DST on 5 Apr 2026 (clocks back 03:00 → 02:00): that local day has 25 hours.
    const nz = 'Pacific/Auckland'
    const closes = Date.parse(endOfLocalDay('2026-04-06', nz))
    expect(new Date(reminderStart(closes, 1, nz)).toISOString()).toBe('2026-04-04T11:00:00.000Z') // 5 Apr 00:00 +13
    expect(new Date(reminderStart(closes, 0, nz)).toISOString()).toBe('2026-04-05T12:00:00.000Z') // 6 Apr 00:00 +12
  })

  it('the same instant is a different lead day in different zones', () => {
    const closes = '2026-11-20T10:00:00.000Z'
    const now = new Date('2026-11-19T11:30:00.000Z')
    // Auckland: it is already 20 Nov 00:30 +13, the close day, so the 1-day lead began on the 19th.
    expect(reminderDue({ expiresAt: closes, leads: [1], now, sentAt: [], timeZone: 'Pacific/Auckland' })).toBe(1)
    // Honolulu: it is 19 Nov 01:30, and the job closes on the 20th at 00:00 local, so the lead began 19th 00:00.
    expect(reminderDue({ expiresAt: closes, leads: [1], now, sentAt: [], timeZone: 'Pacific/Honolulu' })).toBe(1)
    expect(reminderDue({ expiresAt: closes, leads: [1], now: new Date('2026-11-18T09:00:00.000Z'), sentAt: [], timeZone: 'Pacific/Honolulu' })).toBeNull()
  })
})

type Row = Record<string, unknown>
type NotifyArgs = { daysLeft: number; job: Row; sentTo: string[] }

/** A tiny fake Payload: jobs in memory, an email log in memory, and the calls recorded. */
const fakeRequest = (jobs: Row[], tenants: Row[] = [{ id: 1, timezone: 'Pacific/Efate' }]) => {
  const log: Row[] = []
  const updates: Row[] = []
  const contexts: Record<string, unknown>[] = []
  const req = { context: {} as Record<string, unknown> }
  const matches = (row: Row, where: Record<string, unknown>): boolean => {
    const clauses = (where.and as Record<string, Record<string, unknown>>[]) ?? [where as never]

    return clauses.every((clause) =>
      Object.entries(clause).every(([field, op]) => {
        const value = row[field] as never
        const [[name, expected]] = Object.entries(op as object) as [string, never][]
        if (name === 'equals') return String(value) === String(expected)
        if (name === 'not_equals') return String(value) !== String(expected)
        if (name === 'less_than_equal') return value <= expected
        if (name === 'greater_than') return value > expected
        if (name === 'greater_than_equal') return value >= expected

        return true
      }),
    )
  }
  const payload = {
    find: vi.fn(async ({ collection, limit, page, sort, where }: { collection: string; limit?: number; page?: number; sort?: string; where?: Record<string, unknown> }) => {
      const source = collection === 'tenants' ? tenants : collection === 'email-log' ? log : jobs
      const docs = source.filter((row) => !where || matches(row, where))
      if (sort === '-sentAt') docs.sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)))

      const size = limit ?? 100
      const from = ((page ?? 1) - 1) * size

      return { docs: docs.slice(from, from + size), hasNextPage: from + size < docs.length }
    }),
    logger: { error: vi.fn() },
    update: vi.fn(async ({ data, id }: { data: Record<string, unknown>; id: number }) => {
      contexts.push({ ...req.context })
      const job = jobs.find((row) => row.id === id)!
      if (job.fail) throw new Error('boom')
      Object.assign(job, data)
      updates.push({ ...data, id })

      return job
    }),
  }

  return { contexts, log, payload, req: { ...req, payload } as never, reqObject: req, updates }
}

const runTask = async (
  jobs: Row[],
  now: string,
  options: Partial<Parameters<typeof expireJobsTask>[0]> = {},
  tenants?: Row[],
) => {
  const fake = fakeRequest(jobs, tenants)
  const task = expireJobsTask({ batchSize: 2, clock: () => new Date(now), ...options })
  const reqWithPayload = Object.assign(fake.reqObject, { payload: fake.payload })
  const result = (await (task.handler as (args: { req: unknown }) => Promise<{ output: Record<string, number> }>)({
    req: reqWithPayload,
  })) as { output: Record<string, number> }

  return { ...fake, output: result.output }
}

const job = (id: number, expiresAt: string, extra: Record<string, unknown> = {}): Row => ({
  expiresAt,
  id,
  publishedAt: '2026-10-01T00:00:00.000Z',
  status: 'published',
  tenant: 1,
  ...extra,
})

describe('reminderRetry @S-244', () => {
  const row = (recipient: string, status: string, at = 100) => ({ at, recipient, status })

  it('sends to everyone when nothing is logged for the lead, ignoring older rows', () => {
    expect(reminderRetry([], 100)).toEqual({ sentTo: [] })
    expect(reminderRetry([row('a@x.test', 'sent', 99)], 100)).toEqual({ sentTo: [] })
  })

  it('does nothing once every logged recipient was sent or skipped', () => {
    expect(reminderRetry([row('a@x.test', 'sent'), row('b@x.test', 'skipped')], 100)).toBeNull()
  })

  it('retries a failed recipient and names the ones already covered, case-insensitively', () => {
    expect(reminderRetry([row('A@x.test', 'sent'), row('b@x.test', 'failed')], 100)).toEqual({ sentTo: ['a@x.test'] })
  })

  it('does not retry a recipient that failed once and then succeeded', () => {
    expect(reminderRetry([row('b@x.test', 'failed', 100), row('B@x.test', 'sent', 200)], 100)).toBeNull()
  })
})

describe('expireJobsTask @S-244', () => {
  it('is registered as an hourly-queue scheduled task', () => {
    const task = expireJobsTask()
    expect(task.slug).toBe(EXPIRE_JOBS_TASK)
    expect(task.schedule).toEqual([{ cron: '0 5 * * * *', queue: 'hourly' }])
  })

  it('expires published jobs past expiresAt, in batches, as the system with a log note', async () => {
    const now = '2026-11-20T00:00:00.000Z'
    const jobs = [
      job(1, '2026-11-19T10:00:00.000Z'),
      job(2, '2026-11-20T00:00:00.000Z'), // exactly now: expired (the boundary is inclusive)
      job(3, '2026-11-20T00:00:00.001Z'), // a millisecond left: stays
      job(4, '2026-11-01T00:00:00.000Z'),
      job(5, '2026-11-02T00:00:00.000Z', { status: 'pending' }), // not published: untouched
    ]
    const run = await runTask(jobs, now)

    expect(run.updates.map((u) => u.id)).toEqual([1, 2, 4])
    expect(jobs.map((j) => j.status)).toEqual(['expired', 'expired', 'published', 'expired', 'pending'])
    expect(run.contexts.every((c) => c.jobSystem === true && c.jobLogNote === 'expired')).toBe(true)
    expect(run.output).toEqual({ expired: 3, failed: 0, reminded: 0 })
    // Every update passes overrideAccess (a cron has no user).
    for (const call of run.payload.update.mock.calls) expect(call[0]).toMatchObject({ overrideAccess: true })
  })

  it('is safe to re-run: a second run changes nothing', async () => {
    const jobs = [job(1, '2026-11-01T00:00:00.000Z'), job(2, '2026-11-02T00:00:00.000Z'), job(3, '2026-11-03T00:00:00.000Z')]
    await runTask(jobs, '2026-11-20T00:00:00.000Z')
    const again = await runTask(jobs, '2026-11-20T01:00:00.000Z')

    expect(again.updates).toEqual([])
    expect(again.output.expired).toBe(0)
  })

  it('drops lapsed placements in the same write, and keeps live ones', async () => {
    const now = '2026-11-20T00:00:00.000Z'
    const placements = [
      { addOn: 'a', expiresAt: '2026-11-10T00:00:00.000Z', placement: 'featured-in-listings', startsAt: '2026-11-01T00:00:00.000Z' },
      { addOn: 'b', expiresAt: '2026-12-10T00:00:00.000Z', placement: 'featured-in-category', startsAt: '2026-11-01T00:00:00.000Z' },
    ]
    const run = await runTask([job(1, '2026-11-19T00:00:00.000Z', { placements })], now)

    expect(run.updates[0]).toMatchObject({ id: 1, placements: [placements[1]], status: 'expired' })
  })

  it('keeps going when one job fails, and counts it', async () => {
    const jobs = [job(1, '2026-11-01T00:00:00.000Z', { fail: true }), job(2, '2026-11-02T00:00:00.000Z')]
    const run = await runTask(jobs, '2026-11-20T00:00:00.000Z')

    expect(run.output).toEqual({ expired: 1, failed: 1, reminded: 0 })
    expect(jobs[1].status).toBe('expired')
  })

  it('sends a reminder once, then not again on the next run (the log is the record)', async () => {
    const tz = 'Pacific/Efate'
    const closes = endOfLocalDay('2026-11-20', tz)
    const jobs = [job(1, closes), job(2, endOfLocalDay('2026-12-25', tz))]
    const notify = vi.fn(async (_args: NotifyArgs) => 1)
    const first = await runTask(jobs, '2026-11-19T00:00:00.000Z', { notify })

    expect(first.output.reminded).toBe(1)
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toMatchObject({ daysLeft: 1, job: { id: 1 } })

    // sendTemplate would have logged a row; a second hour finds it and stays quiet.
    const fake = fakeRequest(jobs)
    fake.log.push({ event: 'job-expiring-soon', linkedID: '1', recipient: 'a@x.test', sentAt: '2026-11-19T00:05:00.000Z', status: 'sent' })
    const task = expireJobsTask({ clock: () => new Date('2026-11-19T01:05:00.000Z'), notify })
    await (task.handler as (args: { req: unknown }) => Promise<unknown>)({
      req: Object.assign(fake.reqObject, { payload: fake.payload }),
    })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('retries a reminder whose send failed, and sends none when reminders are off', async () => {
    const tz = 'Pacific/Efate'
    const jobs = [job(1, endOfLocalDay('2026-11-20', tz))]
    const fake = fakeRequest(jobs)
    fake.log.push({ event: 'job-expiring-soon', linkedID: '1', recipient: 'a@x.test', sentAt: '2026-11-19T00:05:00.000Z', status: 'failed' })
    const notify = vi.fn(async (_args: NotifyArgs) => 1)
    await (expireJobsTask({ clock: () => new Date('2026-11-19T02:00:00.000Z'), notify }).handler as (a: { req: unknown }) => Promise<unknown>)({
      req: Object.assign(fake.reqObject, { payload: fake.payload }),
    })
    expect(notify).toHaveBeenCalledTimes(1)

    const off = vi.fn(async (_args: NotifyArgs) => 1)
    await runTask(jobs, '2026-11-19T02:00:00.000Z', { notify: off }, [{ id: 1, jobExpiry: { reminderDays: '0' }, timezone: tz }])
    expect(off).not.toHaveBeenCalled()
  })

  it('retries the recipient whose send failed even when another recipient’s succeeded', async () => {
    const tz = 'Pacific/Efate'
    const jobs = [job(1, endOfLocalDay('2026-11-20', tz))]
    const fake = fakeRequest(jobs)
    const at = '2026-11-19T00:05:00.000Z'
    fake.log.push(
      { event: 'job-expiring-soon', linkedID: '1', recipient: 'Owner@x.test', sentAt: at, status: 'sent' },
      { event: 'job-expiring-soon', linkedID: '1', recipient: 'billing@x.test', sentAt: at, status: 'failed' },
    )
    const notify = vi.fn(async (_args: NotifyArgs) => 1)
    await (expireJobsTask({ clock: () => new Date('2026-11-19T02:00:00.000Z'), notify }).handler as (a: { req: unknown }) => Promise<unknown>)({
      req: Object.assign(fake.reqObject, { payload: fake.payload }),
    })

    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toMatchObject({ daysLeft: 1, sentTo: ['owner@x.test'] })

    // Once the billing address has a sent row too, nothing is left to retry.
    fake.log.push({ event: 'job-expiring-soon', linkedID: '1', recipient: 'billing@x.test', sentAt: '2026-11-19T02:00:01.000Z', status: 'sent' })
    await (expireJobsTask({ clock: () => new Date('2026-11-19T03:00:00.000Z'), notify }).handler as (a: { req: unknown }) => Promise<unknown>)({
      req: Object.assign(fake.reqObject, { payload: fake.payload }),
    })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('reads every logged row, so a sent recipient is never emailed again when the log is long', async () => {
    const tz = 'Pacific/Efate'
    const jobs = [job(1, endOfLocalDay('2026-11-20', tz))]
    const fake = fakeRequest(jobs)
    // 150 failed attempts for one address, newest last, then the one that went through.
    for (let i = 0; i < 150; i += 1) {
      fake.log.push({ event: 'job-expiring-soon', linkedID: '1', recipient: 'billing@x.test', sentAt: '2026-11-19T00:05:00.000Z', status: 'failed' })
    }
    fake.log.push({ event: 'job-expiring-soon', linkedID: '1', recipient: 'billing@x.test', sentAt: '2026-11-19T01:00:00.000Z', status: 'sent' })
    const notify = vi.fn(async (_args: NotifyArgs) => 1)
    await (expireJobsTask({ clock: () => new Date('2026-11-19T02:00:00.000Z'), notify }).handler as (a: { req: unknown }) => Promise<unknown>)({
      req: Object.assign(fake.reqObject, { payload: fake.payload }),
    })

    expect(notify).not.toHaveBeenCalled()
  })

  it('uses each tenant’s own lead times', async () => {
    const tz = 'Pacific/Efate'
    const jobs = [job(1, endOfLocalDay('2026-11-20', tz), { tenant: 1 }), job(2, endOfLocalDay('2026-11-20', tz), { tenant: 2 })]
    const notify = vi.fn(async (_args: NotifyArgs) => 1)
    // On 17 Nov local the 3-day lead is due for tenant 1 only; tenant 2 has the default 5 and 1.
    await runTask(jobs, '2026-11-16T14:00:00.000Z', { notify }, [
      { id: 1, jobExpiry: { reminderDays: '3' }, timezone: tz },
      { id: 2, timezone: tz },
    ])
    expect(notify.mock.calls.map((c) => [c[0].job.id, c[0].daysLeft])).toEqual([[1, 3], [2, 5]])
  })
})
