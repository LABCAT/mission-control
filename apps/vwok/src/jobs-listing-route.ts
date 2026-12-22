import type { CmsClient } from '@mission-control/launchpad/cms'
import {
  loadJobListing,
  resolveFilterPath,
  type JobListingView,
  type ListingFacets,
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
  cms: Pick<CmsClient, 'find' | 'findAll'> | null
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
    tenant: siteTenant,
  })
  if (!result.found) return { kind: 'not-found' }

  const section = segments.length > 0 ? resolveFilterPath(segments, result.view.facets) : null
  const copy = sectionCopy(section?.locked ?? {}, result.view.facets)

  return {
    kind: 'listing',
    path: section?.basePath ?? '/jobs',
    view: result.view,
    ...copy,
  }
}
