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
import type { MiddlewareHandler } from 'astro'
import { defineMiddleware } from 'astro:middleware'

import { siteEnv } from './env'
import { headerBannerLoader, siteSettingsLoader } from './header-banner'
import { withSecurityHeaders } from './security-headers'
import { siteLegal, siteMenus } from './site-menus'
import { vwokLegacyAnswer } from './legacy-routes'
import { servePublic } from './public-cache'

const handle = async (
  context: Parameters<MiddlewareHandler>[0],
  next: Parameters<MiddlewareHandler>[1],
): Promise<Response> => {
  // The header banner (S-003), as a loader the theme's layout calls when it draws a page. Nothing
  // is read here, so a redirect or an API answer never costs a CMS request for it.
  context.locals.headerBanner = headerBannerLoader()
  // The footer text, tagline and language from the same settings document (PJ-141).
  context.locals.siteSettings = siteSettingsLoader()
  // The site's menus for the pages that do not draw their own (PJ-141); read only when one asks.
  context.locals.siteMenus = () => siteMenus()
  // Which legal pages are published, so the footer links only those (PJ-145).
  context.locals.siteLegal = () => siteLegal()

  const answer = vwokLegacyAnswer(context.request)

  if (answer !== null) {
    if ('response' in answer) return answer.response

    // Gone: the page renders the 410 so the visitor keeps the site's own chrome.
    context.locals.legacyGone = true
    return next()
  }

  const cached = servePublic({
    env: await siteEnv(),
    next,
    request: context.request,
  })

  return cached ? await cached : next()
}

export const onRequest = defineMiddleware(async (context, next) => {
  const response = await handle(context, next)
  const env = await siteEnv()

  return withSecurityHeaders(response, env.CMS_URL)
})
