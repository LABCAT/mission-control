/**
 * The site-wide header banner (S-003): the one banner block a site manager sets in site
 * settings, drawn above the content of every page.
 *
 * It is the same for every visitor, so it is safe in cached HTML. The read is held at the edge
 * for the same five minutes as a listing, under the site's purge tag, so a page costs no CMS
 * request for it once warm.
 */
import type { BannerBlock } from '@mission-control/rocketship-payload/types'

import { cacheTag, cached, type CacheLike } from './cache'
import type { CmsClient } from './client'

/** Same hold as the listing HTML (`JOB_LISTING_HTML_TTL_SECONDS`): a banner change shows within it. */
export const HEADER_BANNER_TTL_SECONDS = 5 * 60

/**
 * What a site app puts on `Astro.locals.headerBanner` so the theme's `BaseLayout` can draw the
 * banner on every page without each page loading it. A function, so a request that never renders
 * a page (an API call, a redirect) never reads the CMS for it.
 */
export type HeaderBannerLoader = () => Promise<BannerBlock | null>

type SettingsDoc = { headerBanner?: { blockType?: string }[] | null }

/**
 * The header banner, or `null` when the site has none, the CMS has no settings document or the
 * read fails: a page must render without its banner rather than not render. A failed read is
 * not cached.
 */
export const loadHeaderBanner = async ({
  cache,
  cms,
  locale,
  site,
}: {
  cache?: CacheLike
  cms: Pick<CmsClient, 'find'>
  /** The tenant's language: the banner's alt text is a localized field. */
  locale?: string
  site: string
}): Promise<BannerBlock | null> => {
  try {
    const { banner } = await cached(
      `${site}:header-banner:${locale ?? ''}`,
      HEADER_BANNER_TTL_SECONDS,
      async () => {
        // depth 2: the banner's images are uploads, and the block needs their url and size.
        const { docs } = await cms.find('site-settings', { depth: 2, limit: 1, ...(locale ? { locale } : {}) })
        const block = ((docs[0] as SettingsDoc | undefined)?.headerBanner ?? []).find(
          (row) => row?.blockType === 'banner',
        ) as BannerBlock | undefined

        // Above the fold on every page, so the image is loaded eagerly.
        return { banner: block ? ({ ...block, priority: true } satisfies BannerBlock) : null }
      },
      { cache, tags: [cacheTag('site', site)] },
    )

    return banner
  } catch {
    return null
  }
}
