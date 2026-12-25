/**
 * The job listing (`/jobs`) as data: which filters the page owns, how a filter set becomes a
 * Payload query, and how a job document becomes a `JobSummary` for the card.
 *
 * Everything here is pure except `loadJobListing`, which takes a CMS client. A page renders the
 * view that comes back; `jobListingView` builds the same view from data already in hand, so a
 * demo or a test can render a listing without a CMS.
 */
import { DEFAULT_CONTENT_VERSION, readContentVersion, type ContentVersionStore } from '@mission-control/content-cache'

import { cacheTag, cachedResponse, type CacheLike } from '../cms/cache'
import { HTML_BROWSER_MAX_AGE_SECONDS, htmlCacheControl } from '../cms/headers'
import type { CmsClient } from '../cms/client'
import type { CmsWhere } from '../cms/types'
import { contentCacheKey } from '../tenant/cache-key'
import {
  filterQuery,
  parseFilters,
  type FilterControl,
  type FilterDefinition,
  type FilterValues,
} from '../tenant/filters'
import { resolveLocale } from '../tenant/locale'
import { resultsSummary } from '../tenant/pagination'
import type { SiteTenant } from '../tenant/types'
import type { JobSummary } from '../types'

/** A page of jobs. The CMS does the pagination; the listing never renders more than this. */
export const JOB_LISTING_PAGE_SIZE = 20

/**
 * HTML is held at the edge for five minutes when nothing can invalidate it: long enough to absorb
 * a burst, short enough to feel live. A tenant whose content version has been written uses the
 * seven-day lifetime instead, because the version, not the clock, is what refreshes the page (PJ-41).
 */
export const JOB_LISTING_HTML_TTL_SECONDS = 5 * 60

/**
 * `voluntary=1` adds voluntary jobs. They are left out by default: the archive keeps them out
 * and they have their own listing (AUDIT.md, `/jobs/type/voluntary`).
 */
export const VOLUNTARY_PARAM = 'voluntary'

/**
 * `salary={band slug}` keeps the jobs in one of the tenant's salary bands (S-017). The bands are
 * the tenant's own `salary-bands` taxonomy, which a job already points at, so this needs no new
 * data: a job with no band simply never matches.
 */
export const SALARY_PARAM = 'salary'

/** `posted=today|week|month` keeps the jobs published inside that window (S-018). */
export const POSTED_PARAM = 'posted'

/**
 * The date-posted windows, as whole days back from the request's clock. They roll rather than
 * snap to a calendar day, week or month, so "today" is never empty five minutes after midnight and
 * the same URL means the same thing in every timezone a visitor reads it from.
 */
export const POSTED_WINDOWS = { month: 30, today: 1, week: 7 } as const
export type PostedWindow = keyof typeof POSTED_WINDOWS

const isPostedWindow = (value: string | undefined): value is PostedWindow =>
  value !== undefined && Object.hasOwn(POSTED_WINDOWS, value)

/** Filters the listing owns, in the order the form shows them; `page` last so URLs stay stable. */
export const JOB_LISTING_FILTER_NAMES = [
  'q',
  'category',
  'type',
  'location',
  SALARY_PARAM,
  POSTED_PARAM,
  VOLUNTARY_PARAM,
  'page',
] as const

/**
 * The controls `/jobs` shows, in order. A page renders `FilterBar` from this, so the form and the
 * query string cannot drift apart: every control is a filter the listing owns. A site app may
 * pass its own list (labels in the tenant's language, more controls) to `FilterBar` instead.
 */
export const jobFilterControls = (facets: ListingFacets): FilterControl[] => [
  { label: 'Keywords', name: 'q', placeholder: 'Job title or company', type: 'search' },
  {
    anyLabel: 'All categories',
    label: 'Category',
    name: 'category',
    options: facets.categories.map(({ name, slug }) => ({ label: name, value: slug })),
    type: 'select',
  },
  {
    anyLabel: 'All types',
    label: 'Type',
    name: 'type',
    options: facets.types.map(({ name, slug }) => ({ label: name, value: slug })),
    type: 'select',
  },
  {
    anyLabel: 'All locations',
    label: 'Location',
    name: 'location',
    options: facets.locations.map(({ name, slug }) => ({ label: name, value: slug })),
    type: 'select',
  },
  // A tenant with no salary bands has nothing to choose between, so the control is not drawn.
  ...(facets.salaryBands.length > 0
    ? [
        {
          anyLabel: 'Any salary',
          label: 'Salary',
          name: SALARY_PARAM,
          options: facets.salaryBands.map(({ name, slug }) => ({ label: name, value: slug })),
          type: 'select',
        } satisfies FilterControl,
      ]
    : []),
  {
    anyLabel: 'Any time',
    label: 'Date posted',
    name: POSTED_PARAM,
    options: [
      { label: 'Today', value: 'today' },
      { label: 'This week', value: 'week' },
      { label: 'This month', value: 'month' },
    ],
    type: 'select',
  },
  { label: 'Include voluntary jobs', name: VOLUNTARY_PARAM, type: 'checkbox', value: '1' },
]

/** A taxonomy as the listing uses it (from `findAll`, so the fields are present). */
export type ListingRef = { id: number; name: string; slug: string }
export type ListingTypeRef = ListingRef & { isVolunteer: boolean }
export type ListingLocationRef = ListingRef & { parentID: null | number }

/** The tenant's taxonomies, which both the filter controls and the query need. */
export type ListingFacets = {
  categories: ListingRef[]
  locations: ListingLocationRef[]
  salaryBands: ListingRef[]
  types: ListingTypeRef[]
}

/** A placement that puts a job above the others in listings (add-on or manual feature). */
export const FEATURED_PLACEMENT = 'featured-in-listings'

/** How many featured jobs the block above a listing shows. A page stays bounded however many are paid for. */
export const FEATURED_BLOCK_LIMIT = 6

/** Candidates read per request while filling the block, and the most requests made. */
export const FEATURED_CANDIDATE_PAGE_SIZE = 12
export const FEATURED_CANDIDATE_PAGES = 5

/** The slice of a job document the listing reads. The refs are loose because a Payload document
 * may carry an unpopulated id or a null field; `toJobSummary` treats that as "not there".
 * Fetch with `depth: 2` so the refs arrive populated.
 */
export type ListingJob = {
  categories?: (null | number | { id: number; name?: null | string; slug?: null | string })[] | null
  companyName?: null | string
  displayedSalary?: null | string
  expiresAt?: null | string
  id: number | string
  jobType?: null | number | { id: number; isVolunteer?: null | boolean; name?: null | string; slug?: null | string }
  /** A job may name several locations; the card shows the first one. */
  location?:
    | null
    | number
    | { id: number; name?: null | string; slug?: null | string }
    | (null | number | { id: number; name?: null | string; slug?: null | string })[]
  organisation?: null | number | { id: number; name?: null | string; slug?: null | string }
  /** Where the job is featured, and until when (PJ-19). Expired rows are removed daily. */
  placements?:
    | null
    | {
        expiresAt?: null | string
        placement?: null | string
        startsAt?: null | string
      }[]
  publishedAt?: null | string
  slug?: null | string
  title?: null | string
}

type JobOrganisationRef = { name: string; slug?: null | string }

export type ListingHrefs = {
  /** Defaults to `/jobs/${slug}` (the job page, PJ-37). */
  job?: (job: ListingJob) => string
  /** Defaults to `/organisations/${slug}` (the organisation page, PJ-38). */
  organisation?: (organisation: JobOrganisationRef) => string
}

export type JobListingView = {
  /**
   * Jobs with a live `featured-in-listings` placement that match the filters, newest first (S-012).
   * They are drawn above the list and left out of it, so no card appears twice. Only page 1 shows
   * them; later pages are the rest of the jobs.
   */
  featured: JobSummary[]
  /**
   * URL the filter form submits to. On a section page this is `/jobs`: changing a control leaves
   * the section instead of half-applying it, and the value stays visible in the form.
   */
  formAction: string
  definitions: readonly FilterDefinition[]
  facets: ListingFacets
  filters: FilterValues
  /** True when a query-string filter is set; the path slug of a section page does not count. */
  hasActiveFilters: boolean
  /**
   * True when the URL asked for something this listing does not do: a taxonomy slug the tenant
   * lacks, or a page past the end. The HTML is right, but it is not the HTML that URL names, so
   * `serveJobListing` does not store it under that URL's key.
   */
  inexact: boolean
  /** Builds the href for a page of this listing; page 1 is the bare listing URL. */
  href: (page: number) => string
  jobs: JobSummary[]
  locale: string
  page: number
  pageSize: number
  /** `Showing 1–20 of 137 jobs`. */
  summary: string
  total: number
  totalPages: number
}

export type JobListingResult =
  | {
      found: false
      reason: 'unknown-category' | 'unknown-location' | 'unknown-section' | 'unknown-type'
    }
  | { found: true; view: JobListingView }

const refID = (value: null | number | { id: number } | undefined): null | number => {
  if (value === null || value === undefined) return null
  return typeof value === 'object' ? value.id : value
}

const populated = <T extends { id: number }>(value: null | number | T | undefined): null | T =>
  typeof value === 'object' && value !== null ? value : null

/** The filters the page validates against, built from the tenant's own taxonomy slugs. */
export const jobFilterDefinitions = (facets: ListingFacets): FilterDefinition[] => {
  const allowed: Partial<Record<(typeof JOB_LISTING_FILTER_NAMES)[number], readonly string[]>> = {
    category: facets.categories.map((category) => category.slug),
    location: facets.locations.map((location) => location.slug),
    [POSTED_PARAM]: Object.keys(POSTED_WINDOWS),
    [SALARY_PARAM]: facets.salaryBands.map((band) => band.slug),
    type: facets.types.map((type) => type.slug),
    [VOLUNTARY_PARAM]: ['1'],
  }

  return JOB_LISTING_FILTER_NAMES.map((name) => ({ allowed: allowed[name], name }))
}

const idOfSlug = (refs: readonly ListingRef[], slug: null | string | undefined): null | number =>
  refs.find((ref) => ref.slug === slug)?.id ?? null

/**
 * A location filter covers its own subtree: picking an island lists its towns too. The tree is
 * parent → child (region ← island ← town); growing a list while walking it keeps the result
 * independent of the order the rows arrive in, and a cycle cannot loop forever.
 */
export const locationDescendantIDs = (
  locations: readonly ListingLocationRef[],
  slug: string,
): number[] => {
  const root = locations.find((location) => location.slug === slug)
  if (!root) return []

  const children = new Map<number, number[]>()
  for (const location of locations) {
    if (location.parentID === null) continue
    children.set(location.parentID, [...(children.get(location.parentID) ?? []), location.id])
  }

  const ids = [root.id]
  for (let index = 0; index < ids.length; index += 1) {
    for (const child of children.get(ids[index]!) ?? []) {
      if (!ids.includes(child)) ids.push(child)
    }
  }

  return ids
}

/**
 * Jobs that are live at `now`: published and either with no expiry or an expiry still ahead.
 * That is `liveJobsWhere` in `packages/payload-jobs`, restated here because the theme cannot
 * import the CMS server package. Listings, the sitemap and (later) feeds share it, so an
 * expired job can never appear in one while another still lists it.
 */
export const liveJobsWhere = (now: Date = new Date()): CmsWhere => ({
  and: [
    { status: { equals: 'published' } },
    { or: [{ expiresAt: { greater_than: now.toISOString() } }, { expiresAt: { exists: false } }] },
  ],
})

export type ListingWhereOptions = {
  facets: ListingFacets
  filters: FilterValues
  /** The clock that decides whether a job is still live. */
  now?: Date
  /**
   * Volunteer jobs stay off the main listing (S-016). A tenant setting; on unless the tenant
   * turned it off.
   */
  typesListedSeparately?: boolean
}

/** The locations (and their sub-locations) whose name contains every word of a keyword, any case. */
const keywordLocationIDs = (locations: readonly ListingLocationRef[], keyword: string): number[] => {
  const words = keyword.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const ids = new Set<number>()
  for (const location of locations) {
    const name = location.name.toLowerCase()
    if (!words.every((word) => name.includes(word))) continue
    for (const id of locationDescendantIDs(locations, location.slug)) ids.add(id)
  }

  return [...ids]
}

/**
 * The Payload query for a filter set: live jobs only, plus the filters the URL asked for.
 * Expired jobs keep their own page and never appear in a listing.
 */
export const listingWhere = ({
  facets,
  filters,
  now = new Date(),
  typesListedSeparately = true,
}: ListingWhereOptions): CmsWhere => {
  const and: CmsWhere[] = [...(liveJobsWhere(now).and ?? [])]

  const keyword = filters.q?.trim()
  if (keyword) {
    // `companyName` defaults to the organisation's name (PJ-19), so this searches company too.
    // `descriptionText` is the description as plain text, kept by a hook (S-013): the description
    // itself is Lexical JSON, which Postgres can't match.
    const keywordMatches: CmsWhere[] = [
      { companyName: { like: keyword } },
      { title: { like: keyword } },
      { descriptionText: { like: keyword } },
    ]
    // A location whose name has every word of the keyword matches, with its sub-locations: the
    // job names the place by relation, so its name isn't in any column of the job.
    const placeIDs = keywordLocationIDs(facets.locations, keyword)
    if (placeIDs.length > 0) keywordMatches.push({ location: { in: placeIDs } })
    and.push({ or: keywordMatches })
  }

  const categoryID = idOfSlug(facets.categories, filters.category)
  if (categoryID !== null) and.push({ categories: { in: [categoryID] } })

  const typeID = idOfSlug(facets.types, filters.type)
  if (typeID !== null) and.push({ jobType: { equals: typeID } })

  const salaryID = idOfSlug(facets.salaryBands, filters[SALARY_PARAM])
  if (salaryID !== null) and.push({ salaryBand: { equals: salaryID } })

  const posted = filters[POSTED_PARAM]
  if (isPostedWindow(posted)) {
    const since = new Date(now.getTime() - POSTED_WINDOWS[posted] * 24 * 60 * 60 * 1000)
    // Bounded above as well: a job dated in the future is not "posted today" yet.
    and.push({
      and: [
        { publishedAt: { greater_than_equal: since.toISOString() } },
        { publishedAt: { less_than_equal: now.toISOString() } },
      ],
    })
  }

  const locationIDs = filters.location ? locationDescendantIDs(facets.locations, filters.location) : []
  if (locationIDs.length > 0) and.push({ location: { in: locationIDs } })

  const voluntaryTypeIDs = facets.types.filter((type) => type.isVolunteer).map((type) => type.id)
  // Picking a voluntary type is an explicit request for voluntary jobs, so it never empties the
  // page. Otherwise they stay out of the listing unless `voluntary=1` asks for them.
  const wantsVoluntary = filters[VOLUNTARY_PARAM] === '1' || (typeID !== null && voluntaryTypeIDs.includes(typeID))
  if (typesListedSeparately && !wantsVoluntary && voluntaryTypeIDs.length > 0) {
    // `not_in` alone would also drop a job with no type (SQL NULL), so those are kept.
    and.push({ or: [{ jobType: { not_in: voluntaryTypeIDs } }, { jobType: { exists: false } }] })
  }

  return { and }
}

/**
 * The query for the featured block: the listing's own filters, narrowed to jobs with a placement
 * that has started and not ended. The conditions are a coarse prefilter (Postgres may match them
 * on different rows of the placements array); `isFeatured` makes the final call on each job.
 */
export const featuredWhere = (options: ListingWhereOptions): CmsWhere => {
  const now = options.now ?? new Date()
  const base = listingWhere({ ...options, now })

  return {
    and: [
      ...(base.and ?? []),
      { 'placements.placement': { equals: FEATURED_PLACEMENT } },
      { 'placements.startsAt': { less_than_equal: now.toISOString() } },
      { 'placements.expiresAt': { greater_than: now.toISOString() } },
    ],
  }
}

const timeOf = (value: unknown): number => {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'string') return Date.parse(value)
  return Number.NaN
}

/**
 * True when the job carries a live `featured-in-listings` placement at `now`: started, not ended
 * and well formed. The jobs collection's daily task removes ended rows, so this is the guard for
 * the window between a write and that task's run.
 */
export const isFeatured = (job: Pick<ListingJob, 'placements'>, now: Date = new Date()): boolean => {
  const at = now.getTime()

  return (job.placements ?? []).some(
    (row) =>
      Boolean(row) &&
      row?.placement === FEATURED_PLACEMENT &&
      timeOf(row.startsAt) <= at &&
      at < timeOf(row.expiresAt),
  )
}

/**
 * The listing order the founder decided (PJ-39): featured jobs first, newest first, then every
 * other live job newest first. The CMS already returns `-publishedAt`, so this only lifts the
 * featured jobs; jobs keep their relative order within each group.
 */
export const featuredFirst = <T>(
  jobs: readonly T[],
  options: { featured: (job: T) => boolean },
): T[] => {
  const featured: T[] = []
  const rest: T[] = []

  for (const job of jobs) (options.featured(job) ? featured : rest).push(job)

  return [...featured, ...rest]
}

/**
 * A job document as the card needs it, or `null` when it cannot be rendered: a job with no slug
 * has no page, and one with no organisation or company name has no attribution. Callers drop nulls.
 */
export const toJobSummary = (
  job: ListingJob,
  hrefs: ListingHrefs = {},
  now: Date = new Date(),
): JobSummary | null => {
  const title = job.title?.trim()
  const slug = job.slug?.trim()
  const organisation = populated(job.organisation)
  const organisationName = organisation?.name?.trim() || job.companyName?.trim()
  if (!title || !slug || !organisationName) return null

  const type = populated(job.jobType)
  const location = (Array.isArray(job.location) ? job.location : [job.location])
    .map((value) => populated(value))
    .find((value) => value !== null)
  const salary = job.displayedSalary?.trim()

  const organisationUrl = hrefs.organisation
    ? hrefs.organisation({ name: organisationName, slug: organisation?.slug })
    : organisation?.slug
      ? `/organisations/${encodeURIComponent(organisation.slug)}`
      : undefined

  return {
    ...(job.expiresAt ? { closes: job.expiresAt } : {}),
    ...(salary ? { displayedSalary: salary } : {}),
    ...(isFeatured(job, now) ? { featured: true } : {}),
    ...(type?.isVolunteer === true ? { isVolunteer: true } : {}),
    ...(type?.name ? { jobType: type.name } : {}),
    ...(location?.name ? { location: location.name } : {}),
    organisation: { name: organisationName, ...(organisationUrl ? { url: organisationUrl } : {}) },
    title,
    url: hrefs.job ? hrefs.job(job) : `/jobs/${encodeURIComponent(slug)}`,
  }
}

/**
 * The query string for a filter set: form order, no empty values, the page number last. This is the
 * order `listingRedirect` treats as canonical, so a link the site emits never redirects. The cache
 * key sorts separately, because a key only has to be the same for the same request.
 */
const canonicalQuery = (
  values: FilterValues,
  definitions: readonly FilterDefinition[],
  page: number,
): string => {
  const rest: FilterValues = { ...values }
  delete rest.page

  const params = new URLSearchParams(filterQuery(rest, definitions))
  if (page > 1) params.set('page', String(page))

  return params.toString()
}

export type ListingHrefOptions = {
  basePath: string
  definitions: readonly FilterDefinition[]
  filters: FilterValues
  /** Filters fixed by the route (`category` on `/jobs/category/:slug`); not repeated in the query. */
  lockedKeys?: readonly string[]
  page: number
}

/** A page of this listing that keeps the filters, so a shared link shows the same results. */
export const listingHref = ({
  basePath,
  definitions,
  filters,
  lockedKeys = [],
  page,
}: ListingHrefOptions): string => {
  const values: FilterValues = { ...filters }
  for (const key of lockedKeys) delete values[key]

  const query = canonicalQuery(values, definitions, page)
  return query ? `${basePath}?${query}` : basePath
}

/**
 * The listing a request path asks for: `/jobs`, `/jobs/category/:slug` or `/jobs/type/:slug`
 * (with or without a trailing slash). `null` is "this is not a listing path", which the app turns
 * into its own 404. The slug is decoded, so a section with a non-ASCII slug still resolves.
 *
 * A site app dispatches with this and then calls `serveJobListing`, so no app repeats the
 * path-to-filter mapping:
 *
 * ```ts
 * const route = jobListingRoute(Astro.url.pathname)
 * if (!route) return notFound()
 * return serveJobListing({ ...route, cms, render, search: Astro.url.search, site, tenant })
 * ```
 */
export const jobListingRoute = (pathname: string): { basePath: string; locked: FilterValues } | null => {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (path === '/jobs') return { basePath: '/jobs', locked: {} }

  const match = /^\/jobs\/(category|type)\/([^/]+)$/.exec(path)
  if (!match) return null

  const [, kind, rawSlug] = match
  let slug: string
  try {
    slug = decodeURIComponent(rawSlug!)
  } catch {
    // A malformed escape is not a section that exists.
    return null
  }
  if (!slug) return null

  const key = kind === 'category' ? 'category' : 'type'
  return { basePath: `/jobs/${kind}/${encodeURIComponent(slug)}`, locked: { [key]: slug } }
}

/**
 * The listing a clean path names, against the tenant's own taxonomies (the founder's 19 Nov
 * decision, PJ-42): `/jobs/{category}`, `/jobs/{type}`, `/jobs/{location}` and
 * `/jobs/{location}/{category}`. The segments are already decoded. `null` is "no taxonomy has
 * this slug", which a site app answers with the job page (one segment) or a 404.
 *
 * A slug two taxonomies share resolves category first, then type, then location, so a URL always
 * names one listing. A location page also covers the location's sub-locations (see
 * `locationDescendantIDs`).
 */
export const resolveFilterPath = (
  segments: readonly string[],
  facets: ListingFacets,
): { basePath: string; locked: FilterValues } | null => {
  const basePath = `/jobs/${segments.map((segment) => encodeURIComponent(segment)).join('/')}`

  if (segments.length === 1) {
    const [slug] = segments as [string]
    const key = facets.categories.some((ref) => ref.slug === slug)
      ? 'category'
      : facets.types.some((ref) => ref.slug === slug)
        ? 'type'
        : facets.locations.some((ref) => ref.slug === slug)
          ? 'location'
          : null

    return key ? { basePath, locked: { [key]: slug } } : null
  }

  if (segments.length === 2) {
    const [location, category] = segments as [string, string]
    if (
      facets.locations.some((ref) => ref.slug === location) &&
      facets.categories.some((ref) => ref.slug === category)
    ) {
      return { basePath, locked: { category, location } }
    }
  }

  return null
}

/** Purge tags for a site's listing HTML; PJ-41 purges the site tag and the jobs tag. */
export const jobListingCacheTags = (site: string): string[] => [
  cacheTag('site', site),
  cacheTag('site', site, 'jobs'),
]

/** What the edge cache needs for one rendered listing: where to store it and how to purge it. */
export type ListingCache = { key: string; tags: string[]; ttl: number }

export type ListingCacheOptions = {
  basePath: string
  /** Filters the path already fixes (`/jobs/category/trades`), so repeating one in the query changes nothing. */
  lockedKeys?: readonly string[]
  /** The request's raw query string; `page` included. */
  search: null | string | URLSearchParams
  site: string
  /**
   * The tenant's content version (PJ-41). A CMS write bumps it, so every data centre misses instead
   * of relying on a per-colo `purgeTags`. Defaults to `DEFAULT_CONTENT_VERSION` for a site with no
   * KV store, such as the demo.
   */
  version?: string
  /** The edge lifetime of the entry. Defaults to `JOB_LISTING_HTML_TTL_SECONDS`. */
  ttl?: number
}

export type ListingQuery = { filters: FilterValues; page: number }

/** The highest page the listing will serve. Twenty jobs a page makes this 10,000 jobs, far past any
 * real listing, so the clamp costs nothing; without it every number would be its own cache key and
 * a stranger could mint a million entries that all hold the last page.
 */
const MAX_LISTING_PAGE = 500
const MAX_KEYWORD_LENGTH = 100
/** A taxonomy slug as a URL carries it; anything else cannot name a filter. */
const SLUG_PATTERN = /^[\w-]{1,64}$/

/**
 * Read a listing request once, for both the cache key and the CMS query. Going through a single
 * function is what keeps the two from disagreeing: a filter this drops is a filter the listing
 * does not apply, and a page it clamps is the page the listing serves.
 *
 * A keyword is cut to `MAX_KEYWORD_LENGTH`, so an enormous search is still a search rather than a
 * silent "show everything". A page is clamped to `[1, MAX_LISTING_PAGE]`.
 *
 * Taxonomy membership is the one check this cannot make, because it needs the CMS. The loader
 * then drops a slug the tenant does not have, so such a URL renders the unfiltered listing under
 * its own key: correct, merely a wasted entry, and bounded by the slug shape.
 */
export const readListingQuery = (search: null | string | URLSearchParams): ListingQuery => {
  const params = typeof search === 'string' ? new URLSearchParams(search) : (search ?? new URLSearchParams())
  const filters: FilterValues = {}

  for (const name of JOB_LISTING_FILTER_NAMES) {
    const value = params.get(name)?.trim()
    if (!value) continue

    if (name === 'page') continue // read below, it is not a filter
    if (name === 'q') {
      // Trim again after the cut: a space left at the end would make the canonical URL differ from
      // the one it is read back from, and S-024 would redirect it to itself.
      const keyword = value.slice(0, MAX_KEYWORD_LENGTH).trim()
      if (keyword) filters[name] = keyword
      continue
    }
    if (name === VOLUNTARY_PARAM) {
      if (value === '1') filters[name] = value
      continue
    }
    if (name === POSTED_PARAM) {
      if (isPostedWindow(value)) filters[name] = value
      continue
    }
    if (SLUG_PATTERN.test(value)) filters[name] = value
  }

  const raw = params.get('page')?.trim() ?? ''
  const requested = /^\d{1,12}$/.test(raw) ? Number(raw) : 1
  const page = Math.min(Math.max(1, requested), MAX_LISTING_PAGE)

  return { filters, page }
}

/** The query string of a listing request in its one canonical form: filters in form order, `page` last. */
const canonicalSearch = ({ filters, page }: ListingQuery, lockedKeys: readonly string[] = []): string => {
  const params = new URLSearchParams()
  for (const name of JOB_LISTING_FILTER_NAMES) {
    const value = filters[name]
    if (value && !lockedKeys.includes(name)) params.set(name, value)
  }
  if (page > 1) params.set('page', String(page))

  return params.toString()
}

/**
 * Parameters that only say where a visitor came from. They never change what a listing shows, so
 * they are not a reason to redirect (the link a campaign shared keeps its tags) and the edge cache
 * never sees them.
 */
const TRACKING_PARAMETER = /^(?:utm_[\w-]*|gclid|dclid|fbclid|msclkid|yclid|twclid|ttclid|igshid|mc_cid|mc_eid|_ga|_gl)$/i

const parameterName = (pair: string): string => {
  const raw = (pair.split('=', 1)[0] ?? '').replace(/\+/g, ' ')
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export type ListingRedirectOptions = {
  basePath: string
  /** Filters the path already fixes; repeating one in the query is a duplicate of the path. */
  lockedKeys?: readonly string[]
  search: null | string | URLSearchParams
}

/**
 * Where a listing URL should redirect (S-024), or `null` when it already is the canonical URL.
 *
 * One listing has one URL. A parameter the listing does not own, a filter listed out of form order
 * or twice, an empty or malformed value, `page=1`, a different encoding of the same keyword and a
 * filter the path already fixes all name a page that exists under a cleaner URL, so each is a 301
 * to it instead of a second copy search engines would have to choose between. Every rule here
 * depends on the URL alone, never on the tenant's data, so the redirect cannot go stale in a
 * browser that remembers it. (A well-formed slug the tenant does not have is not one of them: a
 * taxonomy gaining that slug must not find visitors already sent away.)
 *
 * Tracking parameters are neither judged nor dropped: they follow the canonical query unchanged.
 */
export const listingRedirect = ({ basePath, lockedKeys = [], search }: ListingRedirectOptions): null | string => {
  const raw = (typeof search === 'string' ? search : (search?.toString() ?? '')).replace(/^\?/, '')
  const pairs = raw.split('&').filter(Boolean)
  const tracking = pairs.filter((pair) => TRACKING_PARAMETER.test(parameterName(pair)))
  const rest = pairs.filter((pair) => !tracking.includes(pair)).join('&')

  const canonical = canonicalSearch(readListingQuery(rest), lockedKeys)
  if (rest === canonical) return null

  const query = [canonical, ...tracking].filter(Boolean).join('&')
  return query ? `${basePath}?${query}` : basePath
}

/**
 * The edge-cache identity of a listing request: site, content version, path and the filters in the
 * URL. It is derived from the request alone, so `serveJobListing` can look the page up before it
 * queries the CMS. Two URLs that differ only in a dropped parameter (a `utm_` tag, `?page=1`) share
 * an entry; two that differ in a filter do not. The version is the same for every page of a site,
 * so bumping it misses the whole site at once (PJ-41).
 */
export const listingCache = ({
  basePath,
  lockedKeys = [],
  search,
  site,
  ttl = JOB_LISTING_HTML_TTL_SECONDS,
  version = DEFAULT_CONTENT_VERSION,
}: ListingCacheOptions): ListingCache => {
  const query = canonicalSearch(readListingQuery(search), lockedKeys)

  return {
    key: contentCacheKey({ site, url: query ? `${basePath}?${query}` : basePath, version }),
    tags: jobListingCacheTags(site),
    ttl,
  }
}

export type JobListingViewInput = {
  basePath: string
  definitions: readonly FilterDefinition[]
  facets: ListingFacets
  /** The featured jobs shown above the list; the view keeps them for page 1 only. */
  featured?: JobSummary[]
  filters: FilterValues
  inexact?: boolean
  /** One page of jobs, already mapped and in CMS order. */
  jobs: JobSummary[]
  locale?: string
  lockedKeys?: readonly string[]
  page: number
  pageSize?: number
  total: number
}

/** The data a listing page renders. Pure: the same input always gives the same view. */
export const jobListingView = (input: JobListingViewInput): JobListingView => {
  const pageSize = input.pageSize ?? JOB_LISTING_PAGE_SIZE
  const total = Number.isFinite(input.total) ? Math.max(0, Math.trunc(input.total)) : 0
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const requested = Number.isFinite(input.page) ? Math.trunc(input.page) : 1
  const page = Math.min(Math.max(requested, 1), totalPages)
  const lockedKeys = [...(input.lockedKeys ?? [])]

  const queryOnly: FilterValues = { ...input.filters }
  for (const key of [...lockedKeys, 'page']) delete queryOnly[key]

  return {
    definitions: input.definitions,
    facets: input.facets,
    featured: page === 1 ? (input.featured ?? []) : [],
    filters: input.filters,
    formAction: lockedKeys.length > 0 ? '/jobs' : input.basePath,
    hasActiveFilters: Object.values(queryOnly).some((value) => value.trim() !== ''),
    inexact: input.inexact ?? false,
    href: (target: number) =>
      listingHref({
        basePath: input.basePath,
        definitions: input.definitions,
        filters: input.filters,
        lockedKeys,
        page: target,
      }),
    jobs: input.jobs,
    locale: input.locale ?? 'en',
    page,
    pageSize,
    summary: resultsSummary({ noun: 'jobs', page, pageSize, total }),
    total,
    totalPages,
  }
}

export type LoadJobListingOptions = {
  /** Needs only the read methods, so a test can pass a small fake. */
  cms: Pick<CmsClient, 'find' | 'findAll'>
  /** Where this listing lives: `/jobs`, `/jobs/category/hospitality` … */
  basePath?: string
  hrefs?: ListingHrefs
  /**
   * The decoded segments after `/jobs` of a clean filter URL (`['port-vila', 'trades']`). The
   * loader reads the taxonomies anyway, so it works out `basePath` and `locked` from them;
   * segments that name no taxonomy are `unknown-section`. Overrides `basePath` and `locked`.
   */
  segments?: readonly string[]
  /** Filters fixed by the route rather than the query string. */
  locked?: FilterValues
  now?: Date
  pageSize?: number
  search: null | string | URLSearchParams
  tenant: SiteTenant
  /**
   * Reads the tenant's own settings (S-016) when the page is actually built, so a cached response
   * never waits on the CMS. Its answer replaces `tenant`.
   */
  resolveTenant?: () => Promise<SiteTenant>
}

/**
 * The tenant's taxonomies, in its own language: `name` is a localized field, so without `locale`
 * a site whose default differs from Payload's gets another locale's labels in its filter bar.
 */
const facetsOf = async (cms: LoadJobListingOptions['cms'], locale: string): Promise<ListingFacets> => {
  const query = { locale, sort: 'name' }
  const [categories, types, locations, salaryBands] = await Promise.all([
    cms.findAll('job-categories', query),
    cms.findAll('job-types', query),
    cms.findAll('locations', query),
    cms.findAll('salary-bands', query),
  ])

  return {
    categories: categories.map(({ id, name, slug }) => ({ id, name, slug })),
    locations: locations.map(({ id, name, parent, slug }) => ({
      id,
      name,
      parentID: refID(parent),
      slug,
    })),
    salaryBands: salaryBands.map(({ id, name, slug }) => ({ id, name, slug })),
    types: types.map(({ id, isVolunteer, name, slug }) => ({
      id,
      isVolunteer: isVolunteer === true,
      name,
      slug,
    })),
  }
}

const unknownSection = (
  locked: FilterValues,
  facets: ListingFacets,
): JobListingResult | null => {
  if (locked.category && idOfSlug(facets.categories, locked.category) === null) {
    return { found: false, reason: 'unknown-category' }
  }
  if (locked.type && idOfSlug(facets.types, locked.type) === null) {
    return { found: false, reason: 'unknown-type' }
  }
  if (locked.location && idOfSlug(facets.locations, locked.location) === null) {
    return { found: false, reason: 'unknown-location' }
  }

  return null
}

/**
 * Load one page of the listing: the tenant's taxonomies, the query string, the jobs.
 *
 * A path slug the tenant does not have (`/jobs/category/nope`) is `found: false`, which the page
 * turns into a 404. A query-string value that is not allowed is dropped instead: a hand-edited
 * URL must not be able to filter by anything.
 */
export const loadJobListing = async (options: LoadJobListingOptions): Promise<JobListingResult> => {
  const { cms, hrefs, now = new Date(), pageSize = JOB_LISTING_PAGE_SIZE, search } = options
  const tenant = options.resolveTenant ? await options.resolveTenant() : options.tenant

  const locale = resolveLocale(tenant)
  const facets = await facetsOf(cms, locale)

  let basePath = options.basePath ?? '/jobs'
  let locked: FilterValues = options.locked ?? {}
  if (options.segments) {
    const section = resolveFilterPath(options.segments, facets)
    if (!section) return { found: false, reason: 'unknown-section' }
    ;({ basePath, locked } = section)
  }
  const definitions = jobFilterDefinitions(facets)
  // The same reading the cache key used, so the HTML stored there is the HTML this URL means.
  // `parseFilters` then drops a taxonomy slug this tenant does not have.
  const query = readListingQuery(search)
  const filters: FilterValues = {
    ...parseFilters(new URLSearchParams(query.filters), definitions),
    ...locked,
  }

  const missing = unknownSection(locked, facets)
  if (missing) return missing

  // A query filter this tenant has no value for was dropped above, so the page will not be the
  // one the URL describes. The answer is still right (an unfiltered or narrower listing), it just
  // must not be stored under a key claiming that filter. A filter the path fixes is not compared:
  // the path wins, and the cache key already leaves it out.
  const lockedKeys = Object.keys(locked)
  const inexact = Object.entries(query.filters).some(
    ([name, value]) => !lockedKeys.includes(name) && filters[name] !== value,
  )

  const typesListedSeparately = tenant.jobListing?.typesListedSeparately !== false
  const where = listingWhere({ facets, filters, now, typesListedSeparately })
  const sort = ['-publishedAt', '-id']
  const page = query.page

  // `locale` covers the job's localized fields: the title the card shows, and the title the
  // keyword filter matches. Both must be in the tenant's language, not Payload's default.
  const queryOptions = { depth: 2, locale, sort }

  // The featured block (S-012) is read first because the list leaves its jobs out: a job shown
  // above the list must not be on page 1 again. Every page excludes them, so paging stays
  // consistent; only page 1 draws the block.
  // The query only prefilters (see `featuredWhere`), so a candidate may fail `isFeatured`. Read
  // candidates page by page until the block is full or they run out, so a stale candidate
  // never hides a valid featured job behind it. The page cap bounds the work.
  const drawn: { id: number; summary: JobSummary }[] = []
  for (let candidatePage = 1; candidatePage <= FEATURED_CANDIDATE_PAGES && drawn.length < FEATURED_BLOCK_LIMIT; candidatePage += 1) {
    const candidates = await cms.find('jobs', {
      ...queryOptions,
      limit: FEATURED_CANDIDATE_PAGE_SIZE,
      page: candidatePage,
      where: featuredWhere({ facets, filters, now, typesListedSeparately }),
    })

    for (const doc of candidates.docs) {
      if (drawn.length >= FEATURED_BLOCK_LIMIT || !isFeatured(doc, now)) continue

      // A job the card cannot draw stays in the list instead of vanishing from the page.
      const summary = toJobSummary(doc, hrefs, now)
      if (summary) drawn.push({ id: doc.id, summary })
    }

    if (!candidates.hasNextPage) break
  }
  const featured = drawn.map((entry) => entry.summary)
  const shown = drawn.map((entry) => entry.id)

  const listWhere: CmsWhere =
    shown.length > 0 ? { and: [...(where.and ?? []), { id: { not_in: shown } }] } : where
  const listOptions = { ...queryOptions, limit: pageSize, where: listWhere }
  let result = await cms.find('jobs', { ...listOptions, page })
  // `?page=99` on a two-page listing: serve the last page rather than an empty one.
  if (result.docs.length === 0 && result.totalDocs > 0 && page > result.totalPages) {
    result = await cms.find('jobs', { ...listOptions, page: result.totalPages })
  }

  const jobs = result.docs
    .map((doc) => toJobSummary(doc, hrefs))
    .filter((job): job is JobSummary => job !== null)

  return {
    found: true,
    view: jobListingView({
      basePath,
      definitions,
      facets,
      featured,
      filters,
      inexact: inexact || result.page !== page,
      jobs,
      locale,
      lockedKeys: Object.keys(locked),
      page: result.page,
      pageSize,
      total: result.totalDocs,
    }),
  }
}

/** The Workers rate-limiting binding, as far as the listing needs it. */
export type SearchRateLimit = {
  /** Who is asking: the visitor's address, or any stable key. */
  key: string
  limiter: { limit: (options: { key: string }) => Promise<{ success: boolean }> }
}

export type ServeJobListingOptions = LoadJobListingOptions & {
  /** Defaults to `caches.default`; with no cache the page is rendered on every request. */
  cache?: CacheLike
  /** Renders the page for a view. The site app passes Astro's `render`. */
  render: (view: JobListingView) => Promise<Response>
  /**
   * Limits keyword searches (`?q=`) that miss the cache. A search is cached per normalised query, so
   * a repeat is free, but each new query costs a CMS read: without a limit a stranger could make
   * one query per request. A hit never spends the allowance, and a limiter that errors lets the
   * request through, because a broken binding must not take the listing down (S-241).
   */
  searchRateLimit?: SearchRateLimit
  /** The tenant slug; scopes the cache key and the purge tags. */
  site: string
  /** The tenant's content version store (KV in production). Absent means version `0`. */
  store?: ContentVersionStore
  /**
   * The version already read for this request. A site that renders several cached pages from one
   * request reads the version once and passes it here.
   */
  version?: string
  /** The content version scope to read; an aggregate site passes `all`. Default: `site`. */
  versionScope?: string
}

/**
 * The whole SSR listing in one call: load the view, render it, and hold the HTML at the edge under
 * the site's content version (PJ-41).
 *
 * The edge lifetime is five minutes: a listing is time-derived (a job's expiry date decides whether
 * it shows, and nothing writes when it passes), so the content version alone cannot refresh it.
 * The version still keys the entry, so a CMS write shows at once. PJ-52 (#154) can lift the TTL
 * once its expiry job bumps the content version.
 *
 * A missing section is a 404 and is not cached: a slug that does not exist must not be stored as
 * "not found" for days after the taxonomy gains it.
 */
export const serveJobListing = async (options: ServeJobListingOptions): Promise<Response> => {
  const { cache, render, searchRateLimit, store, version, versionScope, ...loadOptions } = options
  // A clean path is its own cache identity; the loader works the locked filters out from it.
  const basePath = loadOptions.segments
    ? `/jobs/${loadOptions.segments.map((segment) => encodeURIComponent(segment)).join('/')}`
    : (loadOptions.basePath ?? '/jobs')
  const lockedKeys = Object.keys(loadOptions.locked ?? {})

  // Before the cache, because a junk URL and its canonical one share a cache key: without this the
  // cache would answer `?foo=1` with the page that belongs to the bare URL.
  const redirect = listingRedirect({ basePath, lockedKeys, search: loadOptions.search })
  if (redirect) return movedPermanently(redirect)

  const contentVersion = version ?? (await readContentVersion(store, versionScope ?? loadOptions.site))
  // The key comes from the request, so a hit is answered without touching the CMS.
  const { key, tags, ttl } = listingCache({
    basePath,
    lockedKeys,
    search: loadOptions.search,
    site: loadOptions.site,
    // A listing depends on the clock (a job's expiry date) and nothing writes when a job expires,
    // so the version cannot be its only invalidation: it is always held for the short TTL.
    ttl: JOB_LISTING_HTML_TTL_SECONDS,
    version: contentVersion,
  })

  return cachedResponse(
    key,
    ttl,
    async () => {
      if (searchRateLimit && readListingQuery(loadOptions.search).filters.q) {
        const allowed = await searchRateLimit.limiter.limit({ key: searchRateLimit.key }).catch(() => ({ success: true }))
        if (!allowed.success) {
          return new Response('Too many searches. Try again in a minute.', {
            headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8', 'retry-after': '60' },
            status: 429,
          })
        }
      }

      const result = await loadJobListing(loadOptions)

      if (!result.found) {
        return new Response(notFoundBody(result.reason), {
          headers: { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8' },
          status: 404,
        })
      }

      // A path such as `/jobs/trades` fixes its filter, which is only known now the taxonomies are
      // read: `/jobs/trades?category=trades` is a copy of it.
      const locked = loadOptions.segments
        ? (resolveFilterPath(loadOptions.segments, result.view.facets)?.locked ?? {})
        : (loadOptions.locked ?? {})
      const pathRedirect = listingRedirect({ basePath, lockedKeys: Object.keys(locked), search: loadOptions.search })
      if (pathRedirect) return movedPermanently(pathRedirect)

      const response = await render(result.view)
      if (!result.view.inexact) return response

      // The URL promised a filter or a page this listing does not have, so its HTML does not
      // belong to its key: `?category=made-up-a` and `?category=made-up-b` both render the
      // unfiltered listing, and storing each would waste an entry per made-up slug.
      const headers = new Headers(response.headers)
      headers.set('cache-control', 'no-store')
      return new Response(response.body, { headers, status: response.status })
    },
    // The edge keeps the page for `ttl`; a browser cannot be purged, so it revalidates after a minute.
    { browserCacheControl: htmlCacheControl(ttl, HTML_BROWSER_MAX_AGE_SECONDS).browser, cache, tags },
  )
}

const movedPermanently = (location: string): Response => new Response(null, { headers: { location }, status: 301 })

/** A section slug the tenant does not have is a URL that does not exist, not an empty listing. */
const NOT_FOUND_REASONS: Record<Extract<JobListingResult, { found: false }>['reason'], string> = {
  'unknown-category': 'There is no such job category.',
  'unknown-location': 'There is no such location.',
  'unknown-section': 'There is no such page.',
  'unknown-type': 'There is no such job type.',
}

const notFoundBody = (reason: keyof typeof NOT_FOUND_REASONS): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not found</title>` +
  `<meta name="robots" content="noindex"></head>` +
  `<body><h1>Not found</h1><p>${NOT_FOUND_REASONS[reason]}</p></body></html>`
