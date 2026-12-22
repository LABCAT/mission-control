import { readContentVersion } from '@mission-control/content-cache'
import { cached } from '@mission-control/launchpad/cms'
import {
  jobListingCacheRules,
  jobListingRoute,
  loadListingTaxonomySlugs,
  type ListingTaxonomySlugs,
} from '@mission-control/launchpad/jobs'
import { organisationDirectoryCacheRules } from '@mission-control/launchpad/organisations'
import { servePublicPage } from '@mission-control/launchpad/tenant/page-cache'
import { normaliseCacheRequest, readCacheQuery } from '@mission-control/launchpad/tenant/cache-key'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'

import { SITE_SLUG } from './brand'
import type { SiteEnv } from './env'
import { cmsFromEnv } from './site'
import type { CacheParamRule } from '@mission-control/launchpad/tenant/cache-key'

/**
 * Which requests the public edge cache may serve (PJ-41). Pages only: the account area, the API,
 * `/health` and anything with a file extension (sitemaps, robots, assets) answer for themselves.
 * `/account` and forms are never cached; a form is a POST, which this never touches.
 */
const UNCACHED_PREFIXES = ['/account', '/alerts', '/api', '/health', '/_'] as const

/**
 * The query parameters a path owns, as cache-key rules. Only the job listing (`/jobs`, its
 * category and type sections) and the organisation directory take filters; every other page takes
 * none, so a stray parameter on it is dropped by a 301 instead of minting a duplicate entry.
 * `/jobs/<slug>` is a job page, not a listing, and takes no parameters.
 *
 * A filter value is kept only when it exists: the directory's own option lists, and the tenant's
 * taxonomy slugs for the listing. `taxonomy` is absent when the CMS could not be asked, which
 * leaves the shape check alone rather than redirecting a real filter away.
 */
export const cacheRulesFor = (pathname: string, taxonomy?: ListingTaxonomySlugs): readonly CacheParamRule[] => {
  if (jobListingRoute(pathname)) return jobListingCacheRules(taxonomy)

  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return path === '/organisations' ? organisationDirectoryCacheRules() : []
}

/**
 * The tenant's taxonomy slugs, held under the content version so a CMS write that adds a category
 * is seen at once. Undefined when there is no CMS or it does not answer.
 */
const taxonomyFor = async (env: SiteEnv, store: ReturnType<typeof contentVersionStore>) => {
  const cms = cmsFromEnv(env)
  if (!cms) return undefined

  try {
    const version = await readContentVersion(store, SITE_SLUG)

    return await cached(`${SITE_SLUG}:taxonomy-slugs:${version}`, 300, () => loadListingTaxonomySlugs(cms))
  } catch {
    return undefined
  }
}

/** The listing parameters whose values must exist in the tenant's taxonomy. */
const TAXONOMY_PARAMS = ['category', 'location', 'type'] as const

export const isCacheablePath = (pathname: string): boolean =>
  !UNCACHED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)) &&
  !/\.[a-z0-9]{1,8}$/i.test(pathname)

/**
 * Serve a public page through the edge cache under the tenant's content version, redirecting a
 * non-canonical URL first. The public pages take no query parameters of their own, so any
 * parameter that is not a tracking one is dropped by a 301.
 */
export const servePublic = ({
  env,
  next,
  request,
}: {
  env: SiteEnv
  next: () => Promise<Response>
  request: Request
}): Promise<Response> | null => {
  const url = new URL(request.url)
  if (request.method !== 'GET' || !isCacheablePath(url.pathname)) return null

  const store = contentVersionStore(env)

  return (async () => {
    // Junk is dropped by shape alone first, with no CMS call: a request that needs a redirect is
    // answered before the taxonomy is fetched. Membership is checked only for a listing request
    // that is already canonical and carries a taxonomy filter.
    const shapeRules = cacheRulesFor(url.pathname)
    const canonical = !normaliseCacheRequest({ pathname: url.pathname, rules: shapeRules, search: url.search }).changed
    const { values } = readCacheQuery(url.search, shapeRules)
    const needsTaxonomy =
      canonical && jobListingRoute(url.pathname) !== null && TAXONOMY_PARAMS.some((name) => values[name])
    const taxonomy = needsTaxonomy ? await taxonomyFor(env, store) : undefined

    return servePublicPage({
      normalise: { pathname: url.pathname, rules: cacheRulesFor(url.pathname, taxonomy), search: url.search },
      render: next,
      site: SITE_SLUG,
      store,
    })
  })()
}
