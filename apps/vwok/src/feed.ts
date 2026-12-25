/**
 * The site's job feeds (PJ-122): `/feed/jobs.xml` and `/feed/voluntary-jobs.xml`, RSS 2.0.
 *
 * `@mission-control/payload-rss` knows nothing about jobs. This file is the host side: which jobs
 * (the same live-job rule as the listing, the sitemap and llms.txt), how a job becomes an item,
 * and which origin its links live on. The tenant comes from the site key the CMS client sends, so
 * a site can only ever read its own jobs; the links are made absolute on this site's canonical
 * origin, and the package drops any item that points elsewhere.
 *
 * The old WordPress feeds were `/feed/`, `/rss-feed/` and `/volunteer-jobs/rss-feed/`; the legacy
 * redirect table already sends those here (docs/Checkpoints/2026-11-08-VanuaTwok-Public-Crawl.md).
 * Like a page, a feed is cached under the tenant's content version, so a job published or expired
 * in the CMS reaches the feed the way it reaches the listing.
 */
import { createCmsClient, type CacheLike } from '@mission-control/launchpad/cms'
import type { CmsFindOptions } from '@mission-control/launchpad/cms'
import { jobDetailPath } from '@mission-control/launchpad/jobs/detail'
import { liveJobsWhere, type ListingJob } from '@mission-control/launchpad/jobs'
import { servePublicPage } from '@mission-control/launchpad/tenant/page-cache'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'
import { FEED_JOBS, FEED_VOLUNTARY_JOBS } from '@mission-control/launchpad/redirects/legacy-map'
import { createFeedHandler, DEFAULT_FEED_LIMIT, type FeedItem } from '@mission-control/payload-rss'

import { siteTenant } from './brand'
import { siteEnv, type SiteEnv } from './env'

export type FeedKind = 'jobs' | 'voluntary'

/** The routes the feeds are served at; the legacy redirects point at the same two constants. */
export const FEED_PATHS: Record<FeedKind, string> = { jobs: FEED_JOBS, voluntary: FEED_VOLUNTARY_JOBS }

/** What the feed reads from the CMS. A test passes a stub instead of hitting the network. */
export type FeedCms = {
  find(collection: string, options?: CmsFindOptions): Promise<{ docs: unknown[] }>
  findAll(collection: string, options?: CmsFindOptions): Promise<unknown[]>
}

type FeedJob = ListingJob & {
  descriptionText?: null | string
  seo?: null | { noIndex?: null | boolean }
  status?: null | string
}

/** A description line is a teaser, not the posting: readers follow the link for the rest. */
export const FEED_TEASER_CHARS = 400

const teaser = (text: null | string | undefined): string | undefined => {
  const flat = text?.replace(/\s+/g, ' ').trim()
  if (!flat) return undefined
  return flat.length > FEED_TEASER_CHARS ? `${flat.slice(0, FEED_TEASER_CHARS - 1).trimEnd()}…` : flat
}

const named = <T extends { name?: null | string }>(value: unknown): value is T =>
  typeof value === 'object' && value !== null && typeof (value as T).name === 'string'

const firstLocation = (job: FeedJob): string | undefined => {
  const values = Array.isArray(job.location) ? job.location : [job.location]
  const place = values.find((value) => named<{ name: string }>(value))
  return named<{ name: string }>(place) ? place.name : undefined
}

/** One job as a feed item, or `null` for a job that must not be in a feed (never live, or noindex). */
export const jobFeedItem = (job: FeedJob, now: Date): FeedItem | null => {
  const title = job.title?.trim()
  const slug = job.slug?.trim()
  if (!title || !slug) return null
  // The query already asks for live jobs; checking again means a backend that ignored the filter
  // still cannot put a draft or an expired job in a feed (S-408).
  if (job.status !== 'published') return null
  if (job.expiresAt && new Date(job.expiresAt).getTime() <= now.getTime()) return null
  if (job.seo?.noIndex === true) return null

  const organisation = named<{ name: string }>(job.organisation) ? job.organisation.name : undefined
  const company = job.companyName?.trim() || organisation?.trim()
  const location = firstLocation(job)
  const type = named<{ name: string }>(job.jobType) ? job.jobType.name : undefined
  const categories = (job.categories ?? []).filter((c) => named<{ name: string }>(c)).map((c) => (c as { name: string }).name)

  const facts = [
    company ? `Company: ${company}` : undefined,
    location ? `Location: ${location}` : undefined,
    job.displayedSalary?.trim() ? `Salary: ${job.displayedSalary.trim()}` : undefined,
    job.expiresAt ? `Closes: ${job.expiresAt.slice(0, 10)}` : undefined,
  ].filter((line): line is string => line !== undefined)
  const body = teaser(job.descriptionText)

  return {
    categories: [...(type ? [type] : []), ...categories],
    description: [facts.join('. ') + (facts.length > 0 ? '.' : ''), body].filter(Boolean).join('\n\n') || undefined,
    link: jobDetailPath(slug),
    published: job.publishedAt ?? undefined,
    title: company ? `${title} – ${company}` : title,
  }
}

type FeedContext = { cms: FeedCms; kind: FeedKind; now: Date; siteUrl: string }

const feedHandler = createFeedHandler<FeedJob, FeedContext>({
  // The browser header is set by `servePublicPage` below; this one only has to be valid.
  cacheControl: 'public, max-age=60',
  channel: ({ kind, siteUrl }) => ({
    description:
      kind === 'voluntary'
        ? `The latest voluntary roles on ${siteTenant.name}.`
        : `The latest jobs on ${siteTenant.name}.`,
    language: 'en',
    link: '/',
    selfUrl: `${siteUrl}${FEED_PATHS[kind]}`,
    title: kind === 'voluntary' ? `${siteTenant.name} – Voluntary jobs` : `${siteTenant.name} – Jobs`,
  }),
  find: async ({ cms, kind, now }, limit) => {
    // Voluntary types are a tenant setting on the job type, read the way the listing reads them.
    const types = (await cms.findAll('job-types', {})) as { id: number; isVolunteer?: null | boolean }[]
    const voluntaryIDs = types.filter((type) => type.isVolunteer === true).map((type) => type.id)
    const live = liveJobsWhere(now).and ?? []
    const kindWhere =
      kind === 'voluntary'
        ? voluntaryIDs.length > 0
          ? [{ jobType: { in: voluntaryIDs } }]
          : null
        : voluntaryIDs.length > 0
          ? [{ or: [{ jobType: { not_in: voluntaryIDs } }, { jobType: { exists: false } }] }]
          : []
    // No voluntary types at all: the voluntary feed is empty without asking the CMS for every job.
    if (kindWhere === null) return []

    const { docs } = await cms.find('jobs', {
      depth: 2,
      limit,
      sort: ['-publishedAt', '-id'],
      where: { and: [...live, ...kindWhere] },
    })
    return docs as FeedJob[]
  },
  limit: DEFAULT_FEED_LIMIT,
  mapItem: (job, { now }) => jobFeedItem(job, now),
  origin: ({ siteUrl }) => siteUrl,
})

export type SiteFeedOptions = {
  /** Edge cache; defaults to `caches.default`. */
  cache?: CacheLike
  /** A CMS client to read from; a test passes a stub. */
  cms?: FeedCms
  /** Defaults to the Worker's environment. */
  env?: SiteEnv
  kind: FeedKind
  /** The clock that decides which jobs are live. */
  now?: Date
  request: Request
  /** The canonical origin from `astro.config.mjs` (`site`). */
  siteUrl: null | string
}

const plain = (status: number, body: string, extra: Record<string, string> = {}): Response =>
  new Response(body, {
    headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8', ...extra },
    status,
  })

/**
 * A feed answers 404 with no CMS or no canonical origin (nothing to enumerate, and links must be
 * absolute), and 503 when the CMS cannot be read: never an empty feed, which a reader would take
 * to mean "every job closed" and which the cache must not keep.
 */
export const siteFeed = async ({
  cache,
  cms: givenCms,
  env: givenEnv,
  kind,
  now = new Date(),
  request,
  siteUrl,
}: SiteFeedOptions): Promise<Response> => {
  const env = givenEnv ?? (await siteEnv())
  const cmsUrl = env.CMS_URL?.trim()
  const siteKey = env.SITE_KEY?.trim()
  if (!siteUrl || (!givenCms && (!cmsUrl || !siteKey))) return plain(404, 'Feed is not configured')

  const cms = givenCms ?? createCmsClient({ baseUrl: cmsUrl!, siteKey: siteKey! })
  const url = new URL(request.url)

  // Cached like a page: under the tenant's content version, 301 for a non-canonical query, the
  // short browser max-age. HEAD and conditional requests are answered from the stored body.
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return feedHandler(request, { cms, kind, now, siteUrl })
  }
  try {
    return await servePublicPage({
      ...(cache ? { cache } : {}),
      normalise: { pathname: url.pathname, rules: [], search: url.search },
      render: () => feedHandler(new Request(request.url, { headers: request.headers }), { cms, kind, now, siteUrl }),
      site: siteTenant.slug ?? 'site',
      store: contentVersionStore(env),
    })
  } catch {
    return plain(503, 'Feed is temporarily unavailable', { 'retry-after': '60' })
  }
}
