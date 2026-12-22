import { jobListingCacheRules, jobListingRoute } from '@mission-control/launchpad/jobs'
import { servePublicPage } from '@mission-control/launchpad/tenant/page-cache'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'

import { SITE_SLUG } from './brand'
import type { SiteEnv } from './env'
import type { CacheParamRule } from '@mission-control/launchpad/tenant/cache-key'

/**
 * Which requests the public edge cache may serve (PJ-41). Pages only: the account area, the API,
 * `/health` and anything with a file extension (sitemaps, robots, assets) answer for themselves.
 * `/account` and forms are never cached; a form is a POST, which this never touches.
 */
const UNCACHED_PREFIXES = ['/account', '/alerts', '/api', '/health', '/_'] as const

const ORGANISATION_DIRECTORY_RULES: readonly CacheParamRule[] = [
  { kind: 'value', name: 'type' },
  { kind: 'value', name: 'size' },
]

/**
 * The query parameters a path owns, as cache-key rules. Only the job listing (`/jobs`, its
 * category and type sections) and the organisation directory take filters; every other page takes
 * none, so a stray parameter on it is dropped by a 301 instead of minting a duplicate entry.
 * `/jobs/<slug>` is a job page, not a listing, and takes no parameters.
 */
export const cacheRulesFor = (pathname: string): readonly CacheParamRule[] => {
  if (jobListingRoute(pathname)) return jobListingCacheRules()

  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return path === '/organisations' ? ORGANISATION_DIRECTORY_RULES : []
}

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

  return servePublicPage({
    normalise: {
      pathname: url.pathname,
      rules: cacheRulesFor(url.pathname),
      search: url.search,
    },
    render: next,
    site: SITE_SLUG,
    store: contentVersionStore(env),
  })
}
