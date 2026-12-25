import type { CollectionSlug, Payload, TaskConfig, TaskSlug, Where } from 'payload'

import {
  DEFAULT_PAYLOAD_JOBS_SLUGS,
  isAddOnEnabled,
  liveJobsWhere,
  tenantSiteURL,
  validTimeZone,
  type AccountTenant,
  type PayloadJobsCollectionSlugs,
} from '@mission-control/payload-jobs'

import { ALERT_RUNS_SLUG, isRunMissed } from './alert-runs'
import { createAlertTemplateSender, type AlertEmailSender } from './email'
import { alertManageURL, alertUnsubscribeURL, ALERTS_ADD_ON_KEY, describeAlert } from './service'
import { alertSettings, DEFAULT_DIGEST_HOUR, DEFAULT_DIGEST_MAX_JOBS } from './settings'
import { ALERT_SUBSCRIPTIONS_SLUG } from './subscriptions'

/**
 * The alert digest (PJ-48). An hourly task looks at every tenant with the alerts add-on. Once
 * the tenant's local clock reaches the run hour, each confirmed, active alert that has not been
 * sent today (weekly alerts: only on Mondays) gets one email with the jobs published since its
 * `lastSentAt`, up to the tenant's cap (20 unless changed). `lastSentAt` moves only after the email went out, so running the task
 * again, or twice in one hour, never sends the same alert twice and a failed send is retried.
 *
 * Everything is scoped to the tenant: its alerts, its jobs, its links.
 */

export const RUN_ALERT_DIGEST_TASK = 'run-alert-digest'
/** Defaults; a tenant's own settings win (S-089). */
export const DIGEST_MAX_JOBS = DEFAULT_DIGEST_MAX_JOBS
const PAGE = 100

const MONDAY = 1

/** The tenant's local hour (0-23) and weekday (0 = Sunday) at `instant`. */
export const localClock = (instant: Date, timeZone: string): { date: string; hour: number; weekday: number } => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      day: '2-digit',
      hour: 'numeric',
      hourCycle: 'h23',
      month: '2-digit',
      timeZone: validTimeZone(timeZone),
      weekday: 'short',
      year: 'numeric',
    })
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  ) as Record<string, string>

  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday),
  }
}

/**
 * Is this alert's digest due at `now`? Not before the run hour on the tenant's clock (later in
 * the day is fine, so a late run still sends), weekly ones only on Monday, and never twice on
 * one local day.
 */
export const isDigestDue = ({
  frequency,
  lastSentAt,
  now,
  runHour = DEFAULT_DIGEST_HOUR,
  timeZone,
}: {
  frequency: 'daily' | 'weekly' | null | undefined
  lastSentAt?: null | string
  now: Date
  runHour?: number
  timeZone: string
}): boolean => {
  const today = localClock(now, timeZone)
  if (today.hour < runHour) return false
  if (frequency === 'weekly' && today.weekday !== MONDAY) return false
  if (lastSentAt && localClock(new Date(lastSentAt), timeZone).date === today.date) return false

  return true
}

type Ref = { id: number | string } | number | string
type DigestAlert = {
  active?: boolean | null
  categories?: Ref[] | null
  createdAt: string
  email: string
  frequency?: 'daily' | 'weekly' | null
  id: number | string
  keywords?: null | string
  lastSentAt?: null | string
  locations?: Ref[] | null
  types?: Ref[] | null
}
type DigestJob = { id: number | string; publishedAt?: null | string; slug?: null | string; title?: null | string }

const idOf = (ref: Ref): number | string => (typeof ref === 'object' ? ref.id : ref)
const idsOf = (refs: Ref[] | null | undefined): (number | string)[] => (refs ?? []).map(idOf)

/** The jobs an alert matches that went live after `since`: its filters, the tenant, live only. */
export const matchingJobsWhere = (
  alert: Pick<DigestAlert, 'categories' | 'keywords' | 'locations' | 'types'>,
  { now, since, tenantID }: { now: Date; since: string; tenantID?: number | string },
): Where => {
  const types = idsOf(alert.types)
  const categories = idsOf(alert.categories)
  const locations = idsOf(alert.locations)

  return {
    and: [
      liveJobsWhere(now),
      { publishedAt: { greater_than: since } },
      ...(tenantID === undefined ? [] : [{ tenant: { equals: tenantID } }]),
      ...(types.length > 0 ? [{ jobType: { in: types } }] : []),
      ...(categories.length > 0 ? [{ categories: { in: categories } }] : []),
      ...(locations.length > 0 ? [{ location: { in: locations } }] : []),
      // The same search as the site's listing: the company name or the title.
      ...(alert.keywords
        ? [{ or: [{ companyName: { like: alert.keywords } }, { title: { like: alert.keywords } }] }]
        : []),
    ],
  }
}

export type DigestOptions = {
  alertsSlug?: string
  /** Where a job page lives on the site. */
  jobPath?: (job: { slug?: null | string }) => string
  now?: Date
  runsSlug?: string
  secret: string
  sendEmail?: AlertEmailSender
  slugs?: PayloadJobsCollectionSlugs
  tenantScoped?: boolean
  tenantsSlug?: string
}

export type DigestTenantResult = {
  alertsChecked: number
  emailsFailed: number
  emailsSent: number
  /** Due alerts whose email was skipped (template off, address suppressed). They stay due. */
  emailsSkipped: number
  missedRun: boolean
  tenantID: number | string
}

const defaultJobPath = (job: { slug?: null | string }): string => `/jobs/${job.slug ?? ''}`

const jobList = (base: string, jobs: DigestJob[], jobPath: NonNullable<DigestOptions['jobPath']>): string =>
  jobs.map((job) => `${job.title ?? 'Job'}: ${base}${jobPath(job)}`).join('\n')

/** Run the digest for one tenant at `now`. */
export const runTenantDigest = async (
  payload: Payload,
  tenant: AccountTenant & Record<string, unknown>,
  options: DigestOptions,
): Promise<DigestTenantResult | null> => {
  const {
    alertsSlug = ALERT_SUBSCRIPTIONS_SLUG,
    jobPath = defaultJobPath,
    now = new Date(),
    runsSlug = ALERT_RUNS_SLUG,
    sendEmail = createAlertTemplateSender(),
    slugs = DEFAULT_PAYLOAD_JOBS_SLUGS,
    tenantScoped = true,
  } = options
  if (!isAddOnEnabled(tenant as { addOns?: unknown }, ALERTS_ADD_ON_KEY)) return null

  const { digestHour: runHour, digestMaxJobs: maxJobs } = alertSettings(tenant)
  const tenantID = tenant.id
  const timeZone = validTimeZone(tenant.timezone)
  const base = tenantSiteURL(tenant)
  const scope: Where[] = tenantScoped ? [{ tenant: { equals: tenantID } }] : []
  const live: Where = { and: [...scope, { confirmed: { equals: true } }, { active: { not_equals: false } }] }
  const startedAt = now.toISOString()

  // Page through the tenant's alerts; collect only the ones due now.
  const due: DigestAlert[] = []
  let oldest: null | string = null
  let hasDaily = false
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: alertsSlug as CollectionSlug,
      depth: 1,
      limit: PAGE,
      overrideAccess: true,
      page,
      sort: 'createdAt',
      where: live,
    })
    for (const doc of result.docs as unknown as DigestAlert[]) {
      oldest ??= doc.createdAt
      if (doc.frequency !== 'weekly') hasDaily = true
      if (isDigestDue({ frequency: doc.frequency, lastSentAt: doc.lastSentAt, now, runHour, timeZone })) due.push(doc)
    }
    if (!result.hasNextPage) break
  }

  const lastRun = (
    await payload.find({
      collection: runsSlug as CollectionSlug,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      sort: '-startedAt',
      where: { and: scope },
    })
  ).docs[0] as undefined | { startedAt?: string }
  const missedRun = isRunMissed({
    frequency: hasDaily ? 'daily' : 'weekly',
    lastRunAt: lastRun?.startedAt,
    now,
    oldestAlertAt: oldest,
  })

  if (due.length === 0) return oldest ? { alertsChecked: 0, emailsFailed: 0, emailsSent: 0, emailsSkipped: 0, missedRun, tenantID } : null

  let emailsSent = 0
  let emailsFailed = 0
  let emailsSkipped = 0
  const linkContext = { now, secret: options.secret, tenant }

  for (const alert of due) {
    try {
      const jobs = (
        await payload.find({
          collection: slugs.jobs as CollectionSlug,
          depth: 0,
          limit: maxJobs,
          overrideAccess: true,
          pagination: false,
          select: { publishedAt: true, slug: true, title: true } as never,
          sort: '-publishedAt',
          where: matchingJobsWhere(alert, {
            now,
            since: alert.lastSentAt ?? alert.createdAt,
            tenantID: tenantScoped ? tenantID : undefined,
          }),
        })
      ).docs as unknown as DigestJob[]

      // New jobs but no site address to link to: nothing can be sent, so fail this alert (it is
      // logged and counted) and leave `lastSentAt` alone. The jobs are delivered once a domain is set.
      if (jobs.length > 0 && !base) throw new Error('the site has no domain to build job links with')

      // Nothing new is not a failure and sends nothing, but the window still moves on.
      if (jobs.length > 0 && base) {
        const outcome = await sendEmail(
          'alert-digest',
          {
            email: alert.email,
            id: alert.id,
            tenant: tenantID,
            variables: {
              alertSummary: describeAlert(alert as never),
              frequency: alert.frequency === 'weekly' ? 'weekly' : 'daily',
              jobList: jobList(base, jobs, jobPath),
              manageUrl: await alertManageURL(linkContext, alert.email),
              siteName: String(tenant.name ?? tenant.slug ?? ''),
              unsubscribeUrl: await alertUnsubscribeURL(linkContext, alert.id),
            },
          },
          { alertsSlug, payload },
        )
        // Skipped is not sent: leave `lastSentAt` so the jobs go out once the email can.
        if (outcome === 'skipped') {
          emailsSkipped += 1
          continue
        }
        emailsSent += 1
      }

      await payload.update({
        collection: alertsSlug as CollectionSlug,
        data: { lastSentAt: startedAt } as never,
        id: alert.id,
        overrideAccess: true,
      })
    } catch (error) {
      // Left as it was, so the next run tries this alert again.
      payload.logger.error({ alertID: alert.id, err: error, msg: 'alerts: digest email failed' })
      emailsFailed += 1
    }
  }

  // A run where every email was skipped did nothing worth a log row, and would repeat hourly.
  if (emailsSkipped === due.length) {
    return { alertsChecked: due.length, emailsFailed, emailsSent, emailsSkipped, missedRun, tenantID }
  }

  await payload.create({
    collection: runsSlug as CollectionSlug,
    data: {
      alertsChecked: due.length,
      emailsFailed,
      emailsSent,
      finishedAt: new Date().toISOString(),
      startedAt,
      ...(tenantScoped ? { tenant: tenantID } : {}),
    } as never,
    overrideAccess: true,
  })

  return { alertsChecked: due.length, emailsFailed, emailsSent, emailsSkipped, missedRun, tenantID }
}

/** Run the digest for every tenant, one after another. Multi-tenant sites only. */
export const runAlertDigest = async (payload: Payload, options: DigestOptions): Promise<DigestTenantResult[]> => {
  const results: DigestTenantResult[] = []

  for (let page = 1; ; page += 1) {
    const tenants = await payload.find({
      collection: (options.tenantsSlug ?? 'tenants') as CollectionSlug,
      depth: 0,
      limit: PAGE,
      overrideAccess: true,
      page,
    })
    for (const tenant of tenants.docs) {
      const result = await runTenantDigest(payload, tenant as never, options)
      if (result) results.push(result)
    }
    if (!tenants.hasNextPage) return results
  }
}

/** The hourly task. Cron has six fields: seconds first. */
export const runAlertDigestTask = ({
  cron = '0 5 * * * *',
  queue = 'hourly',
  ...options
}: Omit<DigestOptions, 'now' | 'secret'> & { cron?: string; queue?: string }): TaskConfig => ({
  slug: RUN_ALERT_DIGEST_TASK as TaskSlug,
  handler: async ({ req }) => {
    const results = await runAlertDigest(req.payload, { ...options, secret: req.payload.secret })

    return {
      output: {
        alertsChecked: results.reduce((sum, r) => sum + r.alertsChecked, 0),
        emailsFailed: results.reduce((sum, r) => sum + r.emailsFailed, 0),
        emailsSent: results.reduce((sum, r) => sum + r.emailsSent, 0),
        emailsSkipped: results.reduce((sum, r) => sum + r.emailsSkipped, 0),
        missedRuns: results.filter((r) => r.missedRun).length,
      },
    }
  },
  outputSchema: [
    { name: 'alertsChecked', type: 'number' },
    { name: 'emailsFailed', type: 'number' },
    { name: 'emailsSent', type: 'number' },
    { name: 'emailsSkipped', type: 'number' },
    { name: 'missedRuns', type: 'number' },
  ],
  schedule: [{ cron, queue }],
})
