import { readContentVersion, type ContentVersionStore } from '@mission-control/content-cache'
import { cacheTag, cached, type CacheLike, type CmsClient } from '@mission-control/launchpad/cms'
import type { LegalLinkKind } from '@mission-control/launchpad/legal'
import { loadSite, type MenuView } from '@mission-control/launchpad/pages'
import { resolveLocale } from '@mission-control/launchpad/tenant/locale'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'

import { siteTenant } from './brand'
import { siteEnv } from './env'
import { SITE_COLLECTIONS, cmsFromEnv } from './site'

/** Same hold as the header banner and the listings: a menu edit shows within five minutes. */
export const SITE_MENUS_TTL_SECONDS = 5 * 60

/**
 * The site's top, main and footer menus for a page that is not a CMS page (PJ-141). Before this
 * only CMS pages, the alert pages, the 404 and organisation pages drew the menus, so `/jobs`, a job,
 * the sign-in and every account page had no navigation at all but the logo.
 *
 * The read is held at the edge under the site's purge tag, so a page costs no CMS request for it
 * once warm. A failed read is no menus (the page matters more) and is not cached.
 */
export const siteMenus = async ({
  cache,
  clientFor = cmsFromEnv,
  read = siteEnv,
  store,
}: {
  cache?: CacheLike
  clientFor?: typeof cmsFromEnv
  read?: typeof siteEnv
  /** The content version store; defaults to the one bound in the environment. */
  store?: ContentVersionStore | undefined
} = {}): Promise<MenuView[]> => {
  let cms: CmsClient | null
  let versions: ContentVersionStore | undefined = store
  try {
    const env = await read()
    cms = clientFor(env)
    versions ??= contentVersionStore(env)
  } catch {
    return []
  }
  if (!cms) return []

  const client = cms
  const locale = resolveLocale(siteTenant)
  const site = siteTenant.slug ?? 'site'

  try {
    const version = await readContentVersion(versions, site)

    return await cached(
      `${site}:menus:${locale}:v${version}`,
      SITE_MENUS_TTL_SECONDS,
      async () =>
        (await loadSite({ cms: client, collections: SITE_COLLECTIONS, locale, pathname: '/', tenant: siteTenant })).menus,
      { cache, tags: [cacheTag('site', site)] },
    )
  } catch {
    return []
  }
}

/**
 * Which of the privacy and terms pages are published (PJ-145). They are seeded as drafts, and the
 * footer must not link a page that 404s. Held at the edge like the menus; a failed read is none,
 * so a link is left out rather than risk a dead one.
 */
export const siteLegal = async ({
  cache,
  clientFor = cmsFromEnv,
  read = siteEnv,
  store,
}: {
  cache?: CacheLike
  clientFor?: typeof cmsFromEnv
  read?: typeof siteEnv
  /** The content version store; defaults to the one bound in the environment. */
  store?: ContentVersionStore | undefined
} = {}): Promise<LegalLinkKind[]> => {
  let cms: CmsClient | null
  let versions: ContentVersionStore | undefined = store
  try {
    const env = await read()
    cms = clientFor(env)
    versions ??= contentVersionStore(env)
  } catch {
    return []
  }
  if (!cms) return []

  const client = cms
  const locale = resolveLocale(siteTenant)
  const site = siteTenant.slug ?? 'site'

  try {
    const version = await readContentVersion(versions, site)

    return await cached(
      `${site}:legal:${locale}:v${version}`,
      SITE_MENUS_TTL_SECONDS,
      async () =>
        (await loadSite({ cms: client, collections: SITE_COLLECTIONS, locale, pathname: '/', tenant: siteTenant })).legal,
      { cache, tags: [cacheTag('site', site)] },
    )
  } catch {
    return []
  }
}
