import { legacySlugPart, legacyText } from '../legacy-text'
import type { MysqlReader } from '../mysql-reader'
import type { ImportContext, Importer, MappedDoc, SkippedRow } from '../types'
import { importableStatus } from './jobs'
import { cleanEmail, createPlanProvider, type ImportPlan, type PlanProvider } from './users'

/**
 * Import of the legacy alert subscribers and saved jobs (PJ-66). Applications, CVs, resumes,
 * viewed jobs and MailChimp data are never read (decision 1).
 *
 * - `alerts`: every legacy user whose `jr_alert_status` is `active` becomes ONE alert of the
 *   tenant: email-only (no user link), daily, confirmed, with the same filters (keywords,
 *   locations, types, categories). It does not matter whether the user is migrated: an alert is
 *   an address plus a search. Silent cutover: `lastSentAt` is the import time, so the first
 *   digest only holds jobs posted after it, and nothing is emailed at import. Unsubscribe links
 *   are signed on demand (nothing is stored), so they work from the first send. Two users with
 *   the same address and the same search give one alert. Idempotent by `legacyId` (the
 *   WordPress user id); a re-run only refreshes the address, so what the subscriber has changed
 *   since (filters, paused, unsubscribed) stays.
 * - `saved-jobs`: the `_starred_jobs` user meta (a PHP array of job ids, or a list) becomes one
 *   saved job per migrated user and imported job. Others are skipped and counted. Idempotent by
 *   `legacyRef`; an existing saved job is left alone.
 *
 * The filter meta key names are gathered in `LEGACY_ALERT_META`: they follow the legacy
 * `wp-job-alerts` plugin as far as its audit goes, and a dry run against the live copy is the
 * check. In a dry run the tenant's taxonomies, locations, users and jobs are read as they are:
 * run the earlier importers first for exact counts.
 */

export type AlertsSlugs = {
  alerts: string
  jobCategories: string
  jobs: string
  jobTypes: string
  locations: string
  savedJobs: string
  users: string
}

const DEFAULT_SLUGS: AlertsSlugs = {
  alerts: 'alert-subscriptions',
  jobCategories: 'job-categories',
  jobs: 'jobs',
  jobTypes: 'job-types',
  locations: 'locations',
  savedJobs: 'saved-jobs',
  users: 'users',
}

export const ALERT_STATUS_META = 'jr_alert_status'
export const STARRED_JOBS_META = '_starred_jobs'

/** The user meta keys of a legacy alert. Override the names if the live site differs. */
export const LEGACY_ALERT_META = {
  categories: 'jr_alert_job_cat',
  keywords: 'jr_alert_keywords',
  locations: 'jr_alert_locations',
  types: 'jr_alert_job_type',
} as const
export type AlertMetaKeys = { [K in keyof typeof LEGACY_ALERT_META]: string }

export type AlertsImportOptions = {
  alertMeta?: Partial<AlertMetaKeys>
  /** Frequency of every imported alert. Default `daily` (the legacy cron). */
  frequency?: 'daily' | 'weekly'
  /** Clock, for tests. */
  now?: () => Date
  planProvider?: PlanProvider
  slugs?: Partial<AlertsSlugs>
  /**
   * A filter whose values all fail to resolve would, if dropped, widen the alert to every job.
   * `fail` (default) reports that alert by name and imports nothing for it; `drop` imports it
   * without that filter.
   */
  unresolvedFilters?: 'drop' | 'fail'
}

// ---------------------------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------------------------

/** Sort a copy. `toSorted` is ES2023, past the lib of `apps/cms`, which builds this. */
const sortedCopy = <T>(values: readonly T[], compare: (a: T, b: T) => number): T[] =>
  // oxlint-disable-next-line unicorn/no-array-sort
  [...values].sort(compare)

/**
 * The values of a legacy meta field: a PHP serialized array of strings or numbers, a JSON array,
 * or a comma / newline separated list. Empty and duplicate values are dropped.
 */
export const parseLegacyList = (value: null | string | undefined): string[] => {
  const text = String(value ?? '').trim()
  if (!text) return []
  let items: string[]
  if (/^a:\d+:\{/.test(text)) {
    // Serialized arrays alternate key, value: keep the values.
    items = [...text.matchAll(/s:\d+:"(.*?)";|i:(-?\d+);|d:([\d.]+);/g)]
      .map((match) => (match[1] ?? match[2] ?? match[3])!)
      .filter((_, index) => index % 2 === 1)
  } else if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text)
      items = Array.isArray(parsed) ? parsed.map(String) : []
    } catch {
      items = []
    }
  } else {
    items = text.split(/[,\n]/)
  }
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))]
}

/** Legacy job ids in `_starred_jobs` rows: whole positive numbers only; anything else is dropped. */
export const parseStarredJobs = (values: readonly (null | string | undefined)[]): number[] => {
  const ids = new Set<number>()
  for (const value of values) {
    for (const item of parseLegacyList(value)) {
      const id = Number(item)
      if (Number.isInteger(id) && id > 0) ids.add(id)
    }
  }
  return sortedCopy([...ids], (a, b) => a - b)
}

/** Keywords as the alerts collection stores them: one space between words, at most 200 characters. */
export const cleanKeywords = (value: null | string | undefined): null | string => {
  const text = legacyText(value).replace(/\s+/g, ' ').trim().slice(0, 200).trim()
  return text === '' ? null : text
}

const keyOf = (value: unknown): string => legacySlugPart(String(value ?? '')) || String(value ?? '').trim().toLowerCase()

type TenantTerm = { id: number | string; legacyId?: number; name?: string; slug?: string }
type Resolve = (value: string) => TenantTerm | undefined

/** Look a legacy value up among tenant documents by legacy id, slug or name. */
export const termResolver = (docs: Record<string, any>[]): Resolve => {
  const byKey = new Map<string, TenantTerm>()
  const add = (key: string, doc: TenantTerm) => {
    if (key && !byKey.has(key)) byKey.set(key, doc)
  }
  for (const doc of docs as TenantTerm[]) {
    if (typeof doc.legacyId === 'number') add(`id:${doc.legacyId}`, doc)
    if (doc.slug) add(`k:${keyOf(doc.slug)}`, doc)
    if (doc.name) add(`k:${keyOf(doc.name)}`, doc)
  }
  return (value) => (/^\d+$/.test(value) ? byKey.get(`id:${Number(value)}`) : undefined) ?? byKey.get(`k:${keyOf(value)}`)
}

type Ids = readonly (number | string)[]

/** Within-run identity of an alert, the same idea as the collection's `filterKey`. */
export const alertDedupeKey = (email: string, filters: { categories: Ids; keywords: null | string; locations: Ids; types: Ids }): string => {
  const ids = (list: Ids) => sortedCopy([...new Set(list.map(String))], (a, b) => a.localeCompare(b)).join(',')
  // JSON, so no field can run into the next (keywords may hold any character).
  return JSON.stringify([email, (filters.keywords ?? '').toLowerCase(), ids(filters.categories), ids(filters.types), ids(filters.locations)])
}

// ---------------------------------------------------------------------------------------------
// Importers
// ---------------------------------------------------------------------------------------------

type LegacyAlert = {
  categories: string[]
  email: null | string
  keywords: null | string
  locations: string[]
  types: string[]
  userId: number
}
type LegacySavedJob = { jobId: number; userId: number }
type Doc = Record<string, any>
type Filter = 'categories' | 'locations' | 'types'

const sorted = (record: Record<string, number>) => Object.fromEntries(sortedCopy(Object.entries(record), ([a], [b]) => a.localeCompare(b)))

const tenantDocs = async (ctx: ImportContext, collection: string, tenantPath = 'tenant'): Promise<Doc[]> =>
  (
    await ctx.payload.find({
      collection,
      depth: 0,
      overrideAccess: true,
      pagination: false,
      where: { [tenantPath]: { equals: ctx.tenant } },
    })
  ).docs

const byLegacyId = (docs: Doc[]) => new Map(docs.filter((doc) => typeof doc.legacyId === 'number').map((doc) => [doc.legacyId as number, doc]))

/** `usermeta` rows of the given keys, by user id and key, in row order. */
const readUserMeta = async (reader: MysqlReader, keys: readonly string[]): Promise<Map<number, Record<string, string[]>>> => {
  const byUser = new Map<number, Record<string, string[]>>()
  for await (const row of reader.rows<Record<string, unknown>>('usermeta', {
    key: 'umeta_id',
    params: [...keys],
    where: `meta_key IN (${keys.map(() => '?').join(', ')})`,
  })) {
    const id = Number(row.user_id)
    const entry = byUser.get(id) ?? {}
    ;(entry[String(row.meta_key)] ??= []).push(String(row.meta_value ?? ''))
    byUser.set(id, entry)
  }
  return byUser
}

export const alertsImporters = (
  options: AlertsImportOptions = {},
): { alerts: Importer<LegacyAlert>; savedJobs: Importer<LegacySavedJob> } => {
  const slugs = { ...DEFAULT_SLUGS, ...options.slugs }
  const meta: AlertMetaKeys = { ...LEGACY_ALERT_META, ...options.alertMeta }
  const clock = options.now ?? (() => new Date())
  const provider = options.planProvider ?? createPlanProvider()
  const frequency = options.frequency ?? 'daily'
  const unresolvedFilters = options.unresolvedFilters ?? 'fail'

  const tallies: Record<'alerts' | 'savedJobs', Record<string, number>> = { alerts: {}, savedJobs: {} }
  const count = (group: keyof typeof tallies, key: string, n = 1) => void (tallies[group][key] = (tallies[group][key] ?? 0) + n)

  let cachedPlan: { plan: Promise<ImportPlan>; reader: MysqlReader } | undefined
  const planFor = (reader: MysqlReader) => {
    if (cachedPlan?.reader !== reader) cachedPlan = { plan: provider(reader), reader }
    return cachedPlan.plan
  }
  let plan: ImportPlan | undefined

  // Tenant lookups, one read per run.
  let lookups:
    | { ctx: ImportContext; jobs?: Promise<Map<number, Doc>>; resolve?: Record<Filter, Promise<Resolve>>; users?: Promise<Map<number, Doc>> }
    | undefined
  const lookupsFor = (ctx: ImportContext) => (lookups?.ctx === ctx ? lookups : (lookups = { ctx }))
  const jobsOf = (ctx: ImportContext) => (lookupsFor(ctx).jobs ??= tenantDocs(ctx, slugs.jobs).then(byLegacyId))
  const usersOf = (ctx: ImportContext) => (lookupsFor(ctx).users ??= tenantDocs(ctx, slugs.users, 'tenants.tenant').then(byLegacyId))
  const resolversOf = (ctx: ImportContext) =>
    (lookupsFor(ctx).resolve ??= {
      categories: tenantDocs(ctx, slugs.jobCategories).then(termResolver),
      locations: tenantDocs(ctx, slugs.locations).then(termResolver),
      types: tenantDocs(ctx, slugs.jobTypes).then(termResolver),
    })

  // -------------------------------------------------------------------------------------------
  // Alerts
  // -------------------------------------------------------------------------------------------
  let seenAlerts = new Set<string>()

  const alerts: Importer<LegacyAlert> = {
    collection: slugs.alerts,
    // The filters point at the tenant's taxonomies.
    dependsOn: [],
    map: async (alert, ctx): Promise<MappedDoc | SkippedRow> => {
      if (!alert.email) {
        count('alerts', 'active subscribers without a usable address')
        return { skip: 'no-email' }
      }
      const resolvers = resolversOf(ctx)
      const resolved: Record<Filter, (number | string)[]> = { categories: [], locations: [], types: [] }
      let dropped = 0
      for (const field of ['categories', 'types', 'locations'] as const) {
        const resolve = await resolvers[field]
        for (const value of alert[field]) {
          const found = resolve(value)
          if (found) resolved[field].push(found.id)
          else {
            dropped++
            count('alerts', `filter values not found on the tenant (${field})`)
          }
        }
        // A filter that lost every value would match every job.
        if (alert[field].length > 0 && resolved[field].length === 0 && unresolvedFilters === 'fail') {
          count('alerts', 'alerts left out: a filter has no matching value')
          throw new Error(`Alert of legacy user ${alert.userId}: none of the ${field} filter values exist on this tenant`)
        }
      }

      const dedupe = alertDedupeKey(alert.email, { ...resolved, keywords: alert.keywords })
      if (seenAlerts.has(dedupe)) {
        count('alerts', 'duplicate alerts (same address and filters), merged')
        return { legacyId: alert.userId, skip: 'duplicate-alert' }
      }
      seenAlerts.add(dedupe)

      const decision = plan?.users.get(alert.userId)
      count('alerts', 'alerts to import')
      count('alerts', `alerts ${frequency}`)
      count('alerts', decision && !decision.skip ? 'alerts of migrated users' : 'alerts of users not migrated')
      if (dropped > 0) count('alerts', 'alerts with a dropped filter value')

      return {
        // The subscriber owns these from the first day: a re-run must not undo a pause, an
        // unsubscribe or a changed search.
        createOnly: {
          active: true,
          categories: resolved.categories,
          confirmed: true,
          frequency,
          keywords: alert.keywords,
          lastSentAt: clock().toISOString(),
          locations: resolved.locations,
          types: resolved.types,
        },
        data: { email: alert.email },
        legacyId: alert.userId,
      }
    },
    name: 'alerts',
    read: async function* (reader) {
      tallies.alerts = {}
      seenAlerts = new Set()
      plan = await planFor(reader)

      const status = await readUserMeta(reader, [ALERT_STATUS_META])
      // The last duplicate row wins, as `get_user_meta(..., true)` does.
      const active = new Set([...status].filter(([, entry]) => entry[ALERT_STATUS_META]?.at(-1)?.trim() === 'active').map(([id]) => id))
      count('alerts', 'active subscribers read', active.size)
      const filters = await readUserMeta(reader, Object.values(meta))
      const last = (id: number, key: string) => filters.get(id)?.[key]?.at(-1)

      const rows: LegacyAlert[] = []
      for await (const user of reader.rows<Record<string, unknown>>('users')) {
        const userId = Number(user.ID)
        if (!active.has(userId)) continue
        rows.push({
          categories: parseLegacyList(last(userId, meta.categories)),
          email: cleanEmail(String(user.user_email ?? '')) ?? null,
          keywords: cleanKeywords(last(userId, meta.keywords)),
          locations: parseLegacyList(last(userId, meta.locations)),
          types: parseLegacyList(last(userId, meta.types)),
          userId,
        })
      }
      const found = new Set(rows.map((row) => row.userId))
      count('alerts', 'active subscribers without a user row', [...active].filter((id) => !found.has(id)).length)
      yield* sortedCopy(rows, (a, b) => a.userId - b.userId)
    },
    report: () => sorted(tallies.alerts),
  }

  // -------------------------------------------------------------------------------------------
  // Saved jobs
  // -------------------------------------------------------------------------------------------
  let legacyJobs = new Set<number>()

  const savedJobs: Importer<LegacySavedJob> = {
    collection: slugs.savedJobs,
    dependsOn: ['users', 'jobs'],
    map: async (row, ctx): Promise<MappedDoc | SkippedRow> => {
      const decision = plan?.users.get(row.userId)
      const userDoc = (await usersOf(ctx)).get(row.userId)
      // In a dry run this run's users and jobs do not exist yet: the plan and the legacy job
      // list stand in for them, so the counts match what a real run does.
      if (userDoc === undefined && !(ctx.dryRun && decision !== undefined && !decision.skip)) {
        count('savedJobs', 'saved jobs of users not migrated')
        return { skip: 'user-not-migrated' }
      }
      const jobDoc = (await jobsOf(ctx)).get(row.jobId)
      if (jobDoc === undefined && !(ctx.dryRun && legacyJobs.has(row.jobId))) {
        count('savedJobs', 'saved jobs of jobs not imported')
        return { skip: 'job-not-imported' }
      }

      count('savedJobs', 'saved jobs to import')
      return {
        data: {
          ...(jobDoc ? { job: jobDoc.id } : {}),
          legacyRef: `wp-starred:${row.userId}:${row.jobId}`,
          ...(userDoc ? { user: userDoc.id } : {}),
        },
        // Matched by `legacyRef` (`matchBy`): the collection has no `legacyId`.
        legacyId: row.userId,
      }
    },
    matchBy: { field: 'legacyRef' },
    name: 'saved-jobs',
    read: async function* (reader) {
      tallies.savedJobs = {}
      plan = await planFor(reader)
      legacyJobs = new Set()
      for await (const post of reader.rows<Record<string, unknown>>('posts', { params: ['job_listing'], where: 'post_type = ?' })) {
        if (importableStatus(String(post.post_status ?? ''))) legacyJobs.add(Number(post.ID))
      }
      const starred = await readUserMeta(reader, [STARRED_JOBS_META])
      count('savedJobs', 'users with saved jobs', starred.size)
      for (const [userId, entry] of sortedCopy([...starred], ([a], [b]) => a - b)) {
        for (const jobId of parseStarredJobs(entry[STARRED_JOBS_META] ?? [])) yield { jobId, userId }
      }
    },
    report: () => sorted(tallies.savedJobs),
  }

  return { alerts, savedJobs }
}
