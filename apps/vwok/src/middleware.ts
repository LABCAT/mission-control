/**
 * Answers the legacy URLs before anything else runs (PJ-42).
 *
 * A redirect is a `Response` from here, so it costs no rendering and no CMS read. A retired page
 * is different: it must still show navigation and a search box, so the middleware only records
 * the decision on `locals` and the catch-all page renders when it sees it. Without that split the
 * 410 would be a bare status with no page.
 */
import type { MiddlewareHandler } from 'astro'
import { defineMiddleware } from 'astro:middleware'

import { headerBannerLoader, siteSettingsLoader } from './header-banner'
import { withSecurityHeaders } from './security-headers'
import { siteMenus } from './site-menus'
import { vwokLegacyAnswer } from './legacy-routes'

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

  const answer = vwokLegacyAnswer(context.request)

  if (answer === null) return next()
  if ('response' in answer) return answer.response

  // Gone: the page renders the 410 so the visitor keeps the site's own chrome.
  context.locals.legacyGone = true
  return next()
}

export const onRequest = defineMiddleware(async (context, next) => withSecurityHeaders(await handle(context, next)))
