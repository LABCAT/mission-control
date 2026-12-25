import type { APIRoute } from 'astro'

import { siteFeed } from '../../feed'

/** `/feed/voluntary-jobs.xml` (PJ-122): the latest live voluntary roles. The old volunteer feed redirects here. */
export const GET: APIRoute = ({ request, site }) =>
  siteFeed({ kind: 'voluntary', request, siteUrl: site ? site.origin : null })
