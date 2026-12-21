/**
 * Legacy answers first (PJ-42), then the edge cache (PJ-41).
 *
 * A legacy redirect is a `Response` from here, so it costs no rendering and no CMS read. A
 * retired page is different: it must still show navigation and a search box, so the middleware
 * only records the decision on `locals` and the catch-all page renders when it sees it. Without
 * that split the 410 would be a bare status with no page.
 *
 * Every other public page goes through the edge cache, keyed by the tenant's content version.
 */
import { defineMiddleware } from 'astro:middleware'

import { siteEnv } from './env'
import { vwokLegacyAnswer } from './legacy-routes'
import { servePublic } from './public-cache'
import { parseDirectoryFilters } from '@mission-control/launchpad/organisations/directory'
import type { DirectoryFilters } from '@mission-control/launchpad/organisations/directory'
import type { CacheParamRule } from '@mission-control/launchpad/tenant/cache-key'

export const onRequest = defineMiddleware(async (context, next) => {
  const answer = vwokLegacyAnswer(context.request)

  if (answer !== null) {
    if ('response' in answer) return answer.response

    // Gone: the page renders the 410 so the visitor keeps the site's own chrome.
    context.locals.legacyGone = true
    return next()
  }

  const url = new URL(context.request.url)
  const directoryFilters: DirectoryFilters = parseDirectoryFilters(url.searchParams)
  const directoryFilterRules: readonly CacheParamRule[] = [
    { kind: 'value', name: 'type' },
    { kind: 'value', name: 'size' },
  ]

  const cached = servePublic({
    env: await siteEnv(),
    next,
    request: context.request,
    directoryFilterRules,
  })

  return cached ? await cached : next()
})
