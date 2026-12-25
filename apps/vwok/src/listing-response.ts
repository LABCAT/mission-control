import { experimental_AstroContainer as AstroContainer } from 'astro/container'

import JobsListingView from './components/JobsListingView.astro'
import { contentVersionStore } from '@mission-control/launchpad/tenant/store'

import { siteEnv, turnstileSiteKey } from './env'
import { serveJobsListing } from './jobs-listing-route'
import type { CmsClient, HeaderBannerLoader } from '@mission-control/launchpad/cms'
import type { JobsListingRoute } from './jobs-listing-route'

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
/**
 * The path of the page that draws a listing for a page request (`pages/listing-view.astro`). It is
 * reached only by `Astro.rewrite` from a listing route, never by a visitor.
 */
export const LISTING_VIEW_PATH = '/listing-view'

/** What a listing route hands the page that draws it, through `Astro.locals`. */
export type ListingViewState = {
  alerts: { turnstileSiteKey?: string }
  origin: string
  route: Extract<JobsListingRoute, { kind: 'listing' }>
}

/**
 * PJ-141: a listing drawn through the container has no stylesheet, because component CSS reaches
 * a page only through the page pipeline: the production `/jobs` was unstyled, with the alert form's
 * honeypot showing. A listing route passes `rewrite` and `locals`, and the listing is drawn by a
 * real page (`LISTING_VIEW_PATH`) whose response is what gets cached. Without them (the unit
 * tests) the container draws it, bare, as before.
 */
export type ListingPage = {
  locals: App.Locals
  rewrite: (path: string) => Promise<Response>
}

export const listingResponse = async ({
  cms,
  headerBanner = headerBannerLoader(),
  origin,
  page,
  request,
  segments,
}: {
  page?: ListingPage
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
    render: (route) => {
      if (page) {
        page.locals.listingView = { alerts, origin, route }
        return page.rewrite(LISTING_VIEW_PATH)
      }

      return container.renderToResponse(JobsListingView, {
        locals: { headerBanner } as unknown as App.Locals,
        props: { alerts, origin, route },
        request,
      })
    },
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
