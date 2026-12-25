import { JOB_LISTING_FILTER_NAMES, jobListingRoute } from '@mission-control/launchpad/jobs'
import { organisationDirectoryCacheRules } from '@mission-control/launchpad/organisations'
import type { CacheParamRule } from '@mission-control/launchpad/tenant/cache-key'
import { servePublicPage } from '@mission-control/launchpad/tenant/page-cache'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'

import { SITE_SLUG } from './brand'
import type { SiteEnv } from './env'

/**
 * Which requests the public edge cache may serve (PJ-41). Pages only: the account area, the API,
 * `/health` and anything with a file extension (sitemaps, robots, assets) answer for themselves.
 * `/listing-view` is the page a listing route rewrites to (PJ-141): the middleware runs again on a
 * rewrite, and what that page draws depends on the route that asked, so storing it under its own
 * key would answer the next listing with the wrong one. `serveJobListing` caches the listing itself.
 * `/account` and forms are never cached; a form is a POST, which this never touches.
 */
const UNCACHED_PREFIXES = ['/account', '/alerts', '/api', '/employer', '/health', '/listing-view', '/_'] as const

/**
 * The apply form (`/jobs/<slug>/apply`) is per visitor and reads its own query, so like the other
 * form pages it is never cached and its query is never canonicalised away.
 */
const APPLY_PATH = /^\/jobs\/[^/]+\/apply\/?$/

/**
 * The query parameters a path owns, as cache-key rules. Only the organisation directory takes
 * filters here, and only values that exist; every other page takes none, so a stray parameter on
 * it is dropped by a 301 instead of minting a duplicate entry. `/jobs/<slug>` is a job page and
 * takes no parameters. The job listing is not here: it canonicalises and caches itself
 * (`serveJobListing`), so this never touches it.
 */
export const cacheRulesFor = (pathname: string): readonly CacheParamRule[] => {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return path === '/organisations' ? organisationDirectoryCacheRules() : []
}

/** The job listing (`/jobs`, its category and type sections) is served and cached by the listing. */
const isListingPath = (pathname: string): boolean => jobListingRoute(pathname) !== null

/**
 * `/jobs/{slug}` and `/jobs/{a}/{b}` are a job page or a taxonomy listing, and the path alone does
 * not say which. A listing owns its query (`?page=2`, `?q=`, the filters), so a request that
 * carries one of those goes to the page, which canonicalises and caches it itself; otherwise the
 * generic rules here would 301 it to the bare path (and the bare listing is held for days).
 */
const LISTING_OR_JOB_PATH = /^\/jobs\/[^/]+(\/[^/]+)?\/?$/

const carriesListingQuery = (url: URL): boolean =>
  LISTING_OR_JOB_PATH.test(url.pathname) && JOB_LISTING_FILTER_NAMES.some((name) => url.searchParams.has(name))

export const isCacheablePath = (pathname: string): boolean =>
  !UNCACHED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)) &&
  !isListingPath(pathname) &&
  !APPLY_PATH.test(pathname) &&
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
  // A form's answer comes back as `?form=sent` or `?form=error&reason=...` on the page it was sent
  // from (the contact form, S-005): that page shows the visitor's own result, so it is neither
  // redirected to its bare URL nor stored.
  if (url.searchParams.has('form')) return null
  if (carriesListingQuery(url)) return null

  return servePublicPage({
    normalise: { pathname: url.pathname, rules: cacheRulesFor(url.pathname), search: url.search },
    render: next,
    site: SITE_SLUG,
    store: contentVersionStore(env),
  })
}
