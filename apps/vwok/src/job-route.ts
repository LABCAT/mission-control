import { tenantFromSettings, type CmsClient } from '@mission-control/launchpad/cms'
import { loadJobDetail, type JobDetailView } from '@mission-control/launchpad/jobs/detail'
import { lexicalToHtml } from '@mission-control/rocketship-payload/richtext'

import { siteTenant } from './brand'

/**
 * What `/jobs/{slug}` answers (PJ-37). `gone` is the site's 410 and `not-found` its 404; a live
 * or expired job both render the page (an expired one with the notice, `noindex`, no JobPosting).
 */
export type JobRoute =
  | { kind: 'gone' }
  | { kind: 'job'; view: JobDetailView }
  | { kind: 'not-found' }

/**
 * Resolve one job path. The tenant's rules (expired mode, the 410 window, public views) come from
 * the CMS's site settings, never from this app; if the settings cannot be read the documented
 * defaults apply, so a CMS blip cannot turn a live job into a 404.
 */
export const jobRoute = async ({
  cms,
  now,
  siteUrl,
  slug,
}: {
  cms: Pick<CmsClient, 'find' | 'findBySlug' | 'tenantSettings'> | null
  now?: Date
  siteUrl?: string
  slug: string
}): Promise<JobRoute> => {
  if (!cms || !slug) return { kind: 'not-found' }

  const settings = await cms.tenantSettings().catch(() => null)
  const result = await loadJobDetail({
    cms,
    descriptionHtml: lexicalToHtml,
    now,
    siteUrl,
    slug,
    tenant: tenantFromSettings(settings, siteTenant),
  })

  if (!result.found) return { kind: 'not-found' }
  if (result.status === 'gone') return { kind: 'gone' }

  return { kind: 'job', view: result.view }
}

/**
 * What `/jobs/{a}/{b}` answers when no listing has that location and category. The first segment
 * is a location, or the slug of a job that the old site nested things under
 * (`/jobs/{job}/iiss-logo/`). Only a real job earns the permanent redirect to its page; anything
 * else is a plain 404, so a typo in a category never lands on a location page it did not ask for
 * and a dead URL is never cached as a redirect to another dead URL.
 */
export type ChildFallback = { kind: 'gone' } | { kind: 'not-found' } | { kind: 'redirect'; location: string }

export const jobChildFallback = async ({
  cms,
  now,
  siteUrl,
  slug,
}: {
  cms: Parameters<typeof jobRoute>[0]['cms']
  now?: Date
  siteUrl?: string
  slug: string
}): Promise<ChildFallback> => {
  const route = await jobRoute({ cms, now, siteUrl, slug })

  if (route.kind === 'job') return { kind: 'redirect', location: `/jobs/${encodeURIComponent(slug)}` }

  return { kind: route.kind }
}
