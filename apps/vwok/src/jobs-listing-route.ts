import type { ContentVersionStore } from '@mission-control/content-cache'
import { tenantFromSettings, type CacheLike, type CmsClient } from '@mission-control/launchpad/cms'
import {
  loadJobListing,
  resolveFilterPath,
  serveJobListing,
  type JobListingView,
  type ListingFacets,
  type SearchRateLimit,
} from '@mission-control/launchpad/jobs/listing'

import { siteTenant } from './brand'

/**
 * What `/jobs`, `/jobs/{location|category|type}` and `/jobs/{location}/{category}` answer
 * (PJ-36, PJ-42). The theme owns the loading, the filters and the live-jobs rule; this app only
 * names the routes and the page copy, so nothing about a listing is written twice.
 */
export type JobsListingRoute =
  | { kind: 'listing'; path: string; title: string; description: string; view: JobListingView }
  | { kind: 'not-found' }

const nameOf = (refs: readonly { name: string; slug: string }[], slug: string | undefined): string | undefined =>
  slug ? refs.find((ref) => ref.slug === slug)?.name : undefined

/** The heading and meta description of a section, from the names the tenant gave its taxonomies. */
export const sectionCopy = (
  locked: Record<string, string>,
  facets: ListingFacets,
): { description: string; title: string } => {
  const category = nameOf(facets.categories, locked.category)
  const type = nameOf(facets.types, locked.type)
  const location = nameOf(facets.locations, locked.location)

  const what = category ?? type
  const title = what
    ? `${what} jobs${location ? ` in ${location}` : ''}`
    : location
      ? `Jobs in ${location}`
      : 'Jobs in Vanuatu'
  const description = what || location ? `${title}, from every employer on ${siteTenant.name}.` : 'Jobs in Vanuatu, from every employer on the site.'

  return { description, title }
}

type ListingRoute = Extract<JobsListingRoute, { kind: 'listing' }>

/** The page a loaded view becomes: the section's own path, heading and meta description. */
const routeOf = (view: JobListingView, segments: readonly string[]): ListingRoute => {
  const section = segments.length > 0 ? resolveFilterPath(segments, view.facets) : null

  return { kind: 'listing', path: section?.basePath ?? '/jobs', view, ...sectionCopy(section?.locked ?? {}, view.facets) }
}

type ListingCms = Pick<CmsClient, 'find' | 'findAll'> & Partial<Pick<CmsClient, 'tenantSettings'>>

/**
 * The site's own settings over its branding (S-016: volunteer jobs listed apart is one of them).
 * A CMS that cannot answer leaves the defaults, so the listing still renders.
 */
const listingTenant = async (cms: ListingCms) =>
  tenantFromSettings(await cms.tenantSettings?.().catch(() => null), siteTenant)

/**
 * Resolve a listing request. `segments` are the decoded path segments after `/jobs`: none for the
 * archive itself, otherwise a taxonomy slug or a location and a category. A slug no taxonomy
 * has is `not-found`, never an empty listing, and with no CMS there is nothing to list.
 */
export const jobsListingRoute = async ({
  cms,
  now,
  search,
  segments,
}: {
  cms: ListingCms | null
  now?: Date
  search: null | string | URLSearchParams
  segments: readonly string[]
}): Promise<JobsListingRoute> => {
  if (!cms) return { kind: 'not-found' }

  const result = await loadJobListing({
    cms,
    now,
    search,
    ...(segments.length > 0 ? { segments } : {}),
    resolveTenant: () => listingTenant(cms),
    tenant: siteTenant,
  })

  return result.found ? routeOf(result.view, segments) : { kind: 'not-found' }
}

/**
 * The same listing as a cached response (PJ-36): the HTML is held at the edge for five minutes
 * under the site's purge tags (PJ-41), so a burst of visitors costs one CMS read. `render` draws
 * the page for the route. A 404 is returned as is and never cached, so the caller can show its
 * own not-found page (or, on `/jobs/{slug}`, know that the slug was not a filter either).
 */
export const serveJobsListing = async ({
  cache,
  cms,
  now,
  render,
  search,
  searchRateLimit,
  segments,
  store,
}: {
  cache?: CacheLike
  cms: ListingCms | null
  now?: Date
  render: (route: ListingRoute) => Promise<Response>
  search: string
  /** Limits a keyword search that misses the cache; see `serveJobListing`. */
  searchRateLimit?: SearchRateLimit | undefined
  segments: readonly string[]
  /** The tenant's content version store: a CMS write changes the cache key, so the listing refreshes. */
  store?: ContentVersionStore | undefined
}): Promise<Response> => {
  if (!cms) return new Response(null, { status: 404 })

  return serveJobListing({
    ...(cache ? { cache } : {}),
    cms,
    now,
    render: (view) => render(routeOf(view, segments)),
    search,
    ...(searchRateLimit ? { searchRateLimit } : {}),
    ...(segments.length > 0 ? { segments } : {}),
    site: siteTenant.slug ?? 'site',
    ...(store ? { store } : {}),
    resolveTenant: () => listingTenant(cms),
    tenant: siteTenant,
  })
}
