import type { APIRoute } from 'astro'

import { siteFeed } from '../../feed'

/** `/feed/jobs.xml` (PJ-122): the latest live jobs, RSS 2.0. The old `/feed/` redirects here. */
export const GET: APIRoute = ({ request, site }) =>
  siteFeed({ kind: 'jobs', request, siteUrl: site ? site.origin : null })
