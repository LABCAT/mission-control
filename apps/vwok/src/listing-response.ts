import { experimental_AstroContainer as AstroContainer } from 'astro/container'

import JobsListingView from './components/JobsListingView.astro'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'

import { siteEnv, turnstileSiteKey } from './env'
import { serveJobsListing } from './jobs-listing-route'
import type { CmsClient, HeaderBannerLoader } from '@mission-control/launchpad/cms'

import { headerBannerLoader } from './header-banner'

/**
 * A listing page as an edge-cached `Response` (PJ-36). A page cannot hand its own rendered HTML
 * to the cache, so the listing is rendered through Astro's container; `serveJobListing` stores
 * the result under the site's purge tags. A `404` means the path names no listing.
 *
 * The container has its own `locals`, not the request's, so the header banner loader (S-003) is
 * handed over here; without it the layout would draw listings with no banner. Only `headerBanner`
 * is read from them (the adapter's own locals, `cfContext`, are not), hence the cast.
 */
export const listingResponse = async ({
  cms,
  headerBanner = headerBannerLoader(),
  origin,
  request,
  segments,
}: {
  cms: Pick<CmsClient, 'find' | 'findAll'> | null
  headerBanner?: HeaderBannerLoader
  origin: string
  request: Request
  segments: readonly string[]
}): Promise<Response> => {
  const container = await AstroContainer.create()
  // mission-control: "Get these jobs by email" (S-373). The site key is public and the same for
  // every visitor, so it is safe in HTML held at the edge; nothing per-visitor is drawn.
  const env = await siteEnv()
  const alerts = { turnstileSiteKey: turnstileSiteKey(env) }

  return serveJobsListing({
    cms,
    render: (route) =>
      container.renderToResponse(JobsListingView, {
        locals: { headerBanner } as unknown as App.Locals,
        props: { alerts, origin, route },
        request,
      }),
    search: new URL(request.url).search,
    // A search nobody has made yet costs a CMS read, so it is limited per visitor (S-241).
    ...(env.SEARCH_RATE_LIMIT
      ? {
          searchRateLimit: {
            key: request.headers.get('cf-connecting-ip') ?? 'unknown',
            limiter: env.SEARCH_RATE_LIMIT,
          },
        }
      : {}),
    segments,
    // The same KV the CMS bumps on a content write, so a write changes the listing's cache key.
    store: contentVersionStore(env),
  })
}
