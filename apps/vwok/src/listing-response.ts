import { experimental_AstroContainer as AstroContainer } from 'astro/container'

import JobsListingView from './components/JobsListingView.astro'
import { siteEnv, turnstileSiteKey } from './env'
import { serveJobsListing } from './jobs-listing-route'
import type { CmsClient } from '@mission-control/launchpad/cms'

/**
 * A listing page as an edge-cached `Response` (PJ-36). A page cannot hand its own rendered HTML
 * to the cache, so the listing is rendered through Astro's container; `serveJobListing` stores
 * the result under the site's purge tags. A `404` means the path names no listing.
 */
export const listingResponse = async ({
  cms,
  origin,
  request,
  segments,
}: {
  cms: Pick<CmsClient, 'find' | 'findAll'> | null
  origin: string
  request: Request
  segments: readonly string[]
}): Promise<Response> => {
  const container = await AstroContainer.create()
  // mission-control: "Get these jobs by email" (S-373). The site key is public and the same for
  // every visitor, so it is safe in HTML held at the edge; nothing per-visitor is drawn.
  const alerts = { turnstileSiteKey: turnstileSiteKey(await siteEnv()) }

  return serveJobsListing({
    cms,
    render: (route) => container.renderToResponse(JobsListingView, { props: { alerts, origin, route }, request }),
    search: new URL(request.url).search,
    segments,
  })
}
