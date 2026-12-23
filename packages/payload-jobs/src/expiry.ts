import type { CollectionSlug, Field, GlobalSlug, Payload, PayloadRequest, TaskConfig, TaskSlug, Where } from 'payload'

import { withContextKeys } from './approval'
import { JOB_LOG_NOTE_CONTEXT } from './job-log'
import { JOB_SYSTEM_CONTEXT } from './job-status'
import { endOfLocalDayAfter, validTimeZone } from './local-time'
import { expirePlacements, PLACEMENTS_FIELD, type JobPlacement } from './placements'

/**
 * The hourly expiry task (PJ-52): it moves published jobs past `expiresAt` to `expired`, and sends
 * the "expiring soon" reminders. It runs on the Payload jobs runner (PJ-08): the Worker's hourly
 * cron queues it and the next tick runs it, always with `overrideAccess` because a cron has no user.
 *
 * - Expiring is an ordinary system save of the job. The existing hooks do the rest: the status log
 *   gets an `expired` event (it feeds the organisation History), the `job-expired` email goes out
 *   once (it fires on the transition itself), add-ons hear about it, and the content-version hook
 *   bumps the tenant's cache version so the sites drop the job from their listings (PJ-41).
 * - Reminders are sent `reminderDays` before the close, per tenant (default 5 and 1, as vwok did).
 *   Nothing is stored on the job: the email log is the record of what was sent (see `reminderDue`).
 */

export const EXPIRE_JOBS_TASK = 'expire-jobs'
export const EXPIRING_SOON_EVENT = 'job-expiring-soon'

/** The legacy lead times (decision 20 Nov): 5 days and 1 day before a job closes. */
export const DEFAULT_REMINDER_DAYS: readonly number[] = [5, 1]
const MAX_REMINDER_DAYS = 60
const DAY_MS = 24 * 60 * 60 * 1000

export type ExpirySource = {
  jobExpiry?: { reminderDays?: null | string } | null
  timezone?: null | string
}

/**
 * The lead times in days, largest first. Accepts "5, 1" (the stored text). An empty value is the
 * default; "0" turns reminders off. Anything malformed falls back to the default rather than
 * silently sending nothing.
 */
export const parseReminderDays = (value: unknown): number[] => {
  if (typeof value !== 'string' || value.trim() === '') return [...DEFAULT_REMINDER_DAYS]
  const parts = value.split(/[\s,;]+/).filter(Boolean)
  const days = parts.map(Number)
  if (days.some((day) => !Number.isSafeInteger(day) || day < 0 || day > MAX_REMINDER_DAYS)) {
    return [...DEFAULT_REMINDER_DAYS]
  }

  return [...new Set(days.filter((day) => day > 0))].sort((a, b) => b - a)
}

/** The expiry group on the tenants collection and the single-tenant settings global. */
export const tenantExpiryField = (condition?: (data: Record<string, unknown>) => boolean): Field => ({
  name: 'jobExpiry',
  type: 'group',
  admin: {
    ...(condition ? { condition } : {}),
    description: 'Reminders sent to an employer before a job closes.',
  },
  fields: [
    {
      name: 'reminderDays',
      type: 'text',
      defaultValue: DEFAULT_REMINDER_DAYS.join(', '),
      admin: {
        description:
          'Days before a job closes to email the employer, e.g. "5, 1" (the old site’s setting). Enter 0 for no reminders.',
      },
      validate: (value: null | string | undefined): string | true => {
        if (value === null || value === undefined || value.trim() === '') return true
        const parts = value.split(/[\s,;]+/).filter(Boolean)
        const ok = parts.every((part) => /^\d+$/.test(part) && Number(part) <= MAX_REMINDER_DAYS)

        return ok || `Use whole numbers of days (up to ${MAX_REMINDER_DAYS}), separated by commas`
      },
    },
  ],
})

/** The start of the local day `days` before the local day the job closes on. */
export const reminderStart = (expiresAt: number, days: number, timeZone: string): number =>
  Date.parse(endOfLocalDayAfter(expiresAt, -(days + 1), timeZone)) + 1

/**
 * The reminder to send now, as a number of days, or `null`.
 *
 * A lead time becomes due at the start of the local day that many days before the close, so
 * "1 day" arrives on the day before the job ends whatever the zone or a daylight-saving change.
 * Only the most imminent due lead is sent (a job published inside the window gets one email, not
 * a backlog), and a lead whose start is before the job was published is skipped.
 *
 * Idempotency without a stored flag: the email log is the record. A reminder counts as sent when a
 * row was logged at or after its start, which an earlier lead's row never is (its start is earlier
 * than this lead's, and it was sent before it). Relisting gives the job a new `expiresAt`, so the
 * old rows fall before the new starts. Recipients are tracked one by one: see `reminderRetry`.
 */
export const dueLead = ({
  expiresAt,
  leads,
  now,
  publishedAt,
  timeZone,
}: {
  expiresAt: string
  leads: readonly number[]
  now: Date
  publishedAt?: null | string
  timeZone: string
}): null | { days: number; start: number } => {
  const closes = Date.parse(expiresAt)
  if (!Number.isFinite(closes) || closes <= now.getTime()) return null
  const published = publishedAt ? Date.parse(publishedAt) : Number.NaN

  return (
    leads
      .map((days) => ({ days, start: reminderStart(closes, days, timeZone) }))
      .filter(({ start }) => start <= now.getTime() && !(Number.isFinite(published) && start < published))
      // The most imminent lead has the latest start.
      .sort((a, b) => b.start - a.start)[0] ?? null
  )
}

/** The reminder to send now for a job with no per-recipient detail: `dueLead` unless one was logged. */
export const reminderDue = ({
  sentAt,
  ...rest
}: {
  expiresAt: string
  leads: readonly number[]
  now: Date
  publishedAt?: null | string
  sentAt: readonly number[]
  timeZone: string
}): null | number => {
  const due = dueLead(rest)
  if (!due) return null

  return sentAt.some((at) => at >= due.start) ? null : due.days
}

export type LoggedReminder = { at: number; recipient: string; status: string }

/**
 * What to do about a lead given the log rows written at or after its start (one per recipient: the
 * employer, and a billing address when it differs). Nothing logged: send to everyone. Otherwise
 * retry only when some recipient has a failed row and no sent or skipped one, and tell the notifier
 * who is already covered, so one recipient's success never hides another's failure.
 */
export const reminderRetry = (rows: readonly LoggedReminder[], start: number): null | { sentTo: string[] } => {
  const inLead = rows.filter((row) => row.at >= start)
  if (inLead.length === 0) return { sentTo: [] }
  const sentTo = new Set(inLead.filter((row) => row.status !== 'failed').map((row) => row.recipient.toLowerCase()))
  const retry = inLead.some((row) => row.status === 'failed' && !sentTo.has(row.recipient.toLowerCase()))

  return retry ? { sentTo: [...sentTo] } : null
}

// ---------------------------------------------------------------------------------------------
// The task

type Doc = Record<string, unknown> & { id: number | string }
type Scope = { leads: number[]; tenantID: null | number | string; timeZone: string }

const scopeOf = (source: ExpirySource, tenantID: null | number | string): Scope => ({
  leads: parseReminderDays(source.jobExpiry?.reminderDays),
  tenantID,
  timeZone: validTimeZone(source.timezone),
})

const scopesOf = async ({
  req,
  settingsSlug,
  tenancy,
  tenantsSlug,
}: {
  req: PayloadRequest
  settingsSlug: string
  tenancy: 'multi' | 'single'
  tenantsSlug: string
}): Promise<Scope[]> => {
  if (tenancy !== 'multi') {
    const settings = await req.payload.findGlobal({ depth: 0, overrideAccess: true, req, slug: settingsSlug as GlobalSlug })

    return [scopeOf(settings as unknown as ExpirySource, null)]
  }
  const { docs } = await req.payload.find({
    collection: tenantsSlug as CollectionSlug,
    depth: 0,
    overrideAccess: true,
    pagination: false,
    req,
    select: { jobExpiry: true, timezone: true },
  })

  return docs.map((tenant) => scopeOf(tenant as unknown as ExpirySource, tenant.id))
}

const inTenant = (tenantID: null | number | string): Where[] =>
  tenantID === null ? [] : [{ tenant: { equals: tenantID } }]

export type ExpireJobsTaskOptions = {
  batchSize?: number
  /** The clock, for tests. */
  clock?: () => Date
  /** 6-field cron (seconds first). Default: every hour at :05. */
  cron?: string
  emailLogSlug?: string
  jobsSlug?: string
  /**
   * Send the "expiring soon" reminders. Called with the job, the lead time and the recipients
   * (lower case) already covered for this lead; it must send through `sendTemplate` to the rest and
   * resolve with how many it sent. Leave out when the email engine is off.
   */
  notify?: (args: { daysLeft: number; job: Doc; req: PayloadRequest; sentTo: string[] }) => Promise<number>
  queue?: string
  settingsSlug?: string
  tenancy?: 'multi' | 'single'
  tenantsSlug?: string
}

const LOG_PAGE_SIZE = 100

/**
 * The reminder emails logged for a job since `since`, one per recipient. Every matching row is
 * read, page by page: a cap would let a recipient's sent row fall out of view and be emailed again.
 */
const loggedReminders = async (
  payload: Payload,
  req: PayloadRequest,
  logSlug: string,
  jobID: number | string,
  since: number,
): Promise<LoggedReminder[]> => {
  const rows: LoggedReminder[] = []

  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: logSlug as CollectionSlug,
      depth: 0,
      limit: LOG_PAGE_SIZE,
      overrideAccess: true,
      page,
      req,
      select: { recipient: true, sentAt: true, status: true },
      sort: 'id',
      where: {
        and: [
          { event: { equals: EXPIRING_SOON_EVENT } },
          { linkedID: { equals: String(jobID) } },
          { sentAt: { greater_than_equal: new Date(since).toISOString() } },
        ],
      },
    })

    for (const row of result.docs) {
      const { recipient, sentAt, status } = row as { recipient?: unknown; sentAt?: unknown; status?: unknown }
      const at = Date.parse(String(sentAt))
      if (Number.isFinite(at)) rows.push({ at, recipient: String(recipient ?? ''), status: String(status ?? '') })
    }
    if (!result.hasNextPage) return rows
  }
}

export const expireJobsTask = ({
  batchSize = 100,
  clock = () => new Date(),
  cron = '0 5 * * * *',
  emailLogSlug = 'email-log',
  jobsSlug = 'jobs',
  notify,
  queue = 'hourly',
  settingsSlug = 'job-board-settings',
  tenancy = 'multi',
  tenantsSlug = 'tenants',
}: ExpireJobsTaskOptions = {}): TaskConfig => ({
  // Generic here: the host's generated types only know the slug once the task is registered.
  slug: EXPIRE_JOBS_TASK as TaskSlug,
  outputSchema: [
    { name: 'expired', type: 'number' },
    { name: 'reminded', type: 'number' },
    { name: 'failed', type: 'number' },
  ],
  schedule: [{ cron, queue }],
  handler: async ({ req }) => {
    const now = clock()
    const payload = req.payload
    let expired = 0
    let reminded = 0
    let failed = 0

    const scopes = await scopesOf({ req, settingsSlug, tenancy, tenantsSlug })

    for (const scope of scopes) {
      // 1. Close the jobs whose time has run out. A closed job leaves this query, so a re-run (or
      //    a crash half way) simply carries on with what is left.
      let afterID: null | number | string = null
      for (;;) {
        const { docs } = await payload.find({
          collection: jobsSlug as CollectionSlug,
          depth: 0,
          limit: batchSize,
          overrideAccess: true,
          pagination: false,
          req,
          sort: 'id',
          where: {
            and: [
              { status: { equals: 'published' } },
              { expiresAt: { less_than_equal: now.toISOString() } },
              ...inTenant(scope.tenantID),
              ...(afterID === null ? [] : [{ id: { greater_than: afterID } }]),
            ],
          },
        })
        if (docs.length === 0) break

        for (const doc of docs as unknown as Doc[]) {
          try {
            const placements = Array.isArray(doc[PLACEMENTS_FIELD]) ? (doc[PLACEMENTS_FIELD] as JobPlacement[]) : null
            const kept = placements ? expirePlacements(placements, now) : null
            await withContextKeys(
              req,
              { [JOB_LOG_NOTE_CONTEXT]: 'expired', [JOB_SYSTEM_CONTEXT]: true },
              () =>
                payload.update({
                  collection: jobsSlug as CollectionSlug,
                  data: {
                    status: 'expired',
                    ...(kept && placements && kept.length !== placements.length ? { [PLACEMENTS_FIELD]: kept } : {}),
                  } as never,
                  depth: 0,
                  id: doc.id,
                  overrideAccess: true,
                  req,
                }),
            )
            expired += 1
          } catch (error) {
            failed += 1
            payload.logger.error({ err: error }, `payload-jobs: expiring job ${String(doc.id)} failed`)
          }
        }

        afterID = docs[docs.length - 1].id as number | string
        if (docs.length < batchSize) break
      }

      // 2. Remind the employers of jobs that close soon.
      if (!notify || scope.leads.length === 0) continue
      const horizon = new Date(now.getTime() + (Math.max(...scope.leads) + 2) * DAY_MS)
      afterID = null
      for (;;) {
        const { docs } = await payload.find({
          collection: jobsSlug as CollectionSlug,
          depth: 0,
          limit: batchSize,
          overrideAccess: true,
          pagination: false,
          req,
          sort: 'id',
          where: {
            and: [
              { status: { equals: 'published' } },
              { expiresAt: { greater_than: now.toISOString() } },
              { expiresAt: { less_than_equal: horizon.toISOString() } },
              ...inTenant(scope.tenantID),
              ...(afterID === null ? [] : [{ id: { greater_than: afterID } }]),
            ],
          },
        })
        if (docs.length === 0) break

        for (const doc of docs as unknown as Doc[]) {
          try {
            const due = dueLead({
              expiresAt: String(doc.expiresAt),
              leads: scope.leads,
              now,
              publishedAt: typeof doc.publishedAt === 'string' ? doc.publishedAt : null,
              timeZone: scope.timeZone,
            })
            if (!due) continue
            const retry = reminderRetry(await loggedReminders(payload, req, emailLogSlug, doc.id, due.start), due.start)
            if (!retry) continue
            reminded += await notify({ daysLeft: due.days, job: doc, req, sentTo: retry.sentTo })
          } catch (error) {
            failed += 1
            payload.logger.error({ err: error }, `payload-jobs: expiry reminder for job ${String(doc.id)} failed`)
          }
        }

        afterID = docs[docs.length - 1].id as number | string
        if (docs.length < batchSize) break
      }
    }

    return { output: { expired, failed, reminded } }
  },
})
