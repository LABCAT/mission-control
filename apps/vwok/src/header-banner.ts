import { loadHeaderBanner, type CmsClient, type HeaderBannerLoader } from '@mission-control/launchpad/cms'
import { resolveLocale } from '@mission-control/launchpad/tenant/locale'

import { siteTenant } from './brand'
import { siteEnv, type SiteEnv } from './env'
import { cmsFromEnv } from './site'

/**
 * The loader the middleware puts on `Astro.locals` (S-003), which the theme's layout calls on every
 * page. Nothing is read until a page is drawn, and a deployment with no CMS has no banner.
 */
export const headerBannerLoader =
  (read: () => Promise<SiteEnv> = siteEnv, clientFor: (env: SiteEnv) => CmsClient | null = cmsFromEnv): HeaderBannerLoader =>
  async () => {
    const cms = clientFor(await read())

    return cms ? loadHeaderBanner({ cms, locale: resolveLocale(siteTenant), site: siteTenant.slug ?? 'site' }) : null
  }
