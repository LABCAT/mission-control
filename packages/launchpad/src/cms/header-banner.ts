/**
 * The site-wide header banner (S-003): the one banner block a site manager sets in site
 * settings, drawn above the content of every page.
 *
 * It is the same for every visitor, so it is safe in cached HTML. The read is held at the edge
 * for the same five minutes as a listing, under the site's purge tag, so a page costs no CMS
 * request for it once warm.
 */
import { readContentVersion, type ContentVersionStore } from '@mission-control/content-cache'
import type { BannerBlock } from '@mission-control/rocketship-payload/types'

import { cacheTag, cached, type CacheLike } from './cache'
import type { CmsClient } from './client'
import type { MediaImage } from '../types'

/** Same hold as the listing HTML (`JOB_LISTING_HTML_TTL_SECONDS`): a banner change shows within it. */
export const HEADER_BANNER_TTL_SECONDS = 5 * 60

/**
 * What a site app puts on `Astro.locals.headerBanner` so the theme's `BaseLayout` can draw the
 * banner on every page without each page loading it. A function, so a request that never renders
 * a page (an API call, a redirect) never reads the CMS for it.
 */
export type HeaderBannerLoader = () => Promise<BannerBlock | null>

type SettingsDoc = {
  footerText?: null | string
  logo?: unknown
  siteName?: null | string
  headerBanner?: { blockType?: string }[] | null
  lang?: null | string
  tagline?: null | string
}

/**
 * What a site manager sets in site settings that every page draws (PJ-141): the header banner, the
 * footer text, the tagline under the site name and the page language. Each is `null` when unset.
 */
export type SiteSettingsView = {
  banner: BannerBlock | null
  footerText: null | string
  lang: null | string
  /** The header logo a site manager uploaded; it replaces the one in the site's branding. */
  logo: SiteLogo | null
  /** The site name, for the share-card name and the header when there is no logo. */
  siteName: null | string
  tagline: null | string
}

export type SiteLogo = { alt?: string; height?: number; url: string; variants?: MediaImage['variants']; width?: number }

export type SiteSettingsLoader = () => Promise<SiteSettingsView>

const NO_SETTINGS: SiteSettingsView = {
  banner: null,
  footerText: null,
  lang: null,
  logo: null,
  siteName: null,
  tagline: null,
}

/** An uploaded logo, populated by `depth`. An id (not populated) or an upload with no url is none. */
const logoOrNull = (value: unknown): null | SiteLogo => {
  if (!value || typeof value !== 'object') return null
  const { alt, height, url, variants, width } = value as Record<string, unknown>
  if (typeof url !== 'string' || !url) return null

  return {
    ...(typeof alt === 'string' && alt ? { alt } : {}),
    ...(typeof height === 'number' && height > 0 ? { height } : {}),
    url,
    // The resized copies (PJ-85), when the upload has any.
    ...(variants && typeof variants === 'object' ? { variants: variants as MediaImage['variants'] } : {}),
    ...(typeof width === 'number' && width > 0 ? { width } : {}),
  }
}

const textOrNull = (value: unknown): null | string => (typeof value === 'string' && value.trim() ? value.trim() : null)

/**
 * The site's settings, or none when the CMS has no settings document or the read fails: a page
 * must render without them rather than not render. A failed read is not cached.
 */
export const loadSiteSettings = async ({
  cache,
  cms,
  locale,
  site,
  store,
}: {
  cache?: CacheLike
  cms: Pick<CmsClient, 'find'>
  /** The tenant's language: the banner's alt text is a localized field. */
  locale?: string
  site: string
  /**
   * The tenant's content version store. The version goes into the cache key, so a settings write
   * (which bumps it) cannot be answered by the copy cached before it, and a page cached under the
   * new version cannot be built from the old settings.
   */
  store?: ContentVersionStore | undefined
}): Promise<SiteSettingsView> => {
  try {
    const version = await readContentVersion(store, site)

    return await cached(
      `${site}:site-settings:${locale ?? ''}:v${version}`,
      HEADER_BANNER_TTL_SECONDS,
      async () => {
        // depth 2: the banner's images are uploads, and the block needs their url and size.
        const { docs } = await cms.find('site-settings', { depth: 2, limit: 1, ...(locale ? { locale } : {}) })
        const doc = docs[0] as SettingsDoc | undefined
        const block = (doc?.headerBanner ?? []).find((row) => row?.blockType === 'banner') as BannerBlock | undefined

        return {
          // Above the fold on every page, so the image is loaded eagerly.
          banner: block ? ({ ...block, priority: true } satisfies BannerBlock) : null,
          footerText: textOrNull(doc?.footerText),
          lang: textOrNull(doc?.lang),
          logo: logoOrNull(doc?.logo),
          siteName: textOrNull(doc?.siteName),
          tagline: textOrNull(doc?.tagline),
        } satisfies SiteSettingsView
      },
      { cache, tags: [cacheTag('site', site)] },
    )
  } catch {
    return NO_SETTINGS
  }
}

/** The header banner alone (S-003), or `null` when the site has none or the read fails. */
export const loadHeaderBanner = async (options: Parameters<typeof loadSiteSettings>[0]): Promise<BannerBlock | null> =>
  (await loadSiteSettings(options)).banner
