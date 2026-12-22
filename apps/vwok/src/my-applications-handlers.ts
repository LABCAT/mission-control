import {
  applicationRows,
  listMyApplications,
  MY_APPLICATIONS_PATH,
  type ApplicationRow,
} from '@mission-control/launchpad/my-applications'
import { signInUrl } from '@mission-control/launchpad/sign-in'
import { readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

/**
 * Data behind `/account/applications` (PJ-83): the signed-in seeker's own applications on this
 * site. The CMS decides whose they are (the session) and which site (the site key); nothing here
 * names a user or a tenant.
 */
export type MyApplicationsEnv = { CMS_URL?: string; SITE_KEY?: string }

export type MyApplicationsPage =
  | { kind: 'redirect'; location: string }
  | { kind: 'rows'; rows: ApplicationRow[] }
  | { kind: 'seekers-only' }
  | { kind: 'unavailable' }

export const loadMyApplicationsPage = async (
  request: Request,
  env: MyApplicationsEnv,
): Promise<MyApplicationsPage> => {
  const cmsUrl = env.CMS_URL?.trim()
  const siteKey = env.SITE_KEY?.trim()
  if (!cmsUrl || !siteKey) return { kind: 'unavailable' }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { kind: 'redirect', location: signInUrl(MY_APPLICATIONS_PATH) }

  const result = await listMyApplications({ cmsUrl, siteKey }, token)
  if (result.ok) return { kind: 'rows', rows: applicationRows(result.value) }
  if (result.status === 401) return { kind: 'redirect', location: signInUrl(MY_APPLICATIONS_PATH) }
  if (result.status === 403) return { kind: 'seekers-only' }

  return { kind: 'unavailable' }
}
