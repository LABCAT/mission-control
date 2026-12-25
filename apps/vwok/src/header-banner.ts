import {
  loadHeaderBanner,
  loadSiteSettings,
  type CmsClient,
  type HeaderBannerLoader,
  type SiteSettingsLoader,
  type SiteSettingsView,
} from '@mission-control/launchpad/cms'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'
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
    const env = await read()
    const cms = clientFor(env)

    return cms
      ? loadHeaderBanner({ cms, locale: resolveLocale(siteTenant), site: siteTenant.slug ?? 'site', store: contentVersionStore(env) })
      : null
  }

const NONE: SiteSettingsView = { banner: null, footerText: null, lang: null, logo: null, siteName: null, tagline: null }

/**
 * The loader for everything a site manager sets in site settings that every page draws: banner,
 * footer text, tagline and language (PJ-141). Before this only the banner was read, so the other
 * fields saved in the admin changed nothing on the site.
 */
export const siteSettingsLoader =
  (read: () => Promise<SiteEnv> = siteEnv, clientFor: (env: SiteEnv) => CmsClient | null = cmsFromEnv): SiteSettingsLoader =>
  async () => {
    const env = await read()
    const cms = clientFor(env)

    return cms
      ? loadSiteSettings({ cms, locale: resolveLocale(siteTenant), site: siteTenant.slug ?? 'site', store: contentVersionStore(env) })
      : NONE
  }
