import { loadAccountJobs, type AccountJob } from '@mission-control/launchpad/account'
import {
  exportJobApplicationsCSV,
  JOB_APPLICATIONS_NOTICES,
  JOB_APPLICATIONS_PATH,
  loadJobApplications,
  SAFE_JOB_ID,
  type ApplicationsFailure,
  type JobApplications,
} from '@mission-control/launchpad/employer'
import { clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'

/**
 * The employer's applications screen (PJ-82, S-052): the page loader and the CSV download behind
 * it. Plain Request to Response functions with the environment passed in. The CMS decides whose
 * applications may be read (PJ-46); nothing here chooses an organisation, and every answer is
 * private and never cached because it holds applicants' details and CV links.
 */
export type JobApplicationsEnv = { CMS_URL?: string; SITE_KEY?: string }

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }

const isSecure = (request: Request): boolean => new URL(request.url).protocol === 'https:'

const clientFor = (env: JobApplicationsEnv) =>
  env.CMS_URL?.trim() && env.SITE_KEY?.trim() && siteTenant.slug
    ? { cmsUrl: env.CMS_URL.trim(), siteKey: env.SITE_KEY.trim(), tenantSlug: siteTenant.slug }
    : null

const signedOut = (request: Request, returnTo: string) => ({
  cookies: clearSignInCookies({ secure: isSecure(request) }),
  kind: 'redirect' as const,
  location: signInUrl(returnTo),
})

const jobParam = (url: URL): null | string => {
  const value = url.searchParams.get('job')?.trim() ?? ''

  return SAFE_JOB_ID.test(value) ? value : null
}

export type JobApplicationsPage =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { jobs: AccountJob[]; kind: 'pick'; notice: null | string; truncated: boolean }
  | { jobs: AccountJob[]; kind: 'ready'; data: JobApplications; jobId: string }
  | { kind: 'unavailable' }

/** What `/account/job-applications` shows: the organisation's jobs, and one job's applications when one is chosen. */
export const loadJobApplicationsPage = async (request: Request, env: JobApplicationsEnv): Promise<JobApplicationsPage> => {
  const client = clientFor(env)
  if (!client) return { kind: 'unavailable' }

  const url = new URL(request.url)
  const back = `${JOB_APPLICATIONS_PATH}${url.search}`
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(JOB_APPLICATIONS_PATH) }

  const jobs = await loadAccountJobs(client, token)
  if (!jobs.ok) {
    if (jobs.code === 'not_authenticated') return signedOut(request, back)
    if (jobs.code === 'forbidden' || jobs.code === 'not_found') {
      return { jobs: [], kind: 'pick', notice: 'This account is not linked to an organisation yet.', truncated: false }
    }

    return { kind: 'unavailable' }
  }

  const jobId = jobParam(url)
  const asked = url.searchParams.get('job')
  if (!jobId) {
    const notice = asked ? JOB_APPLICATIONS_NOTICES.not_found : null

    return { jobs: jobs.data.jobs, kind: 'pick', notice, truncated: jobs.data.truncated }
  }

  const page = Number(url.searchParams.get('page'))
  const result = await loadJobApplications(client, token, jobId, Number.isFinite(page) ? page : 1)
  if (result.ok) return { data: result.data, jobId, jobs: jobs.data.jobs, kind: 'ready' }
  if (result.code === 'not_authenticated') return signedOut(request, back)

  return {
    jobs: jobs.data.jobs,
    kind: 'pick',
    notice: JOB_APPLICATIONS_NOTICES[result.code satisfies ApplicationsFailure],
    truncated: jobs.data.truncated,
  }
}

const refused = (status: number, message: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${message}</title><p>${message}</p>`,
    { headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' }, status },
  )

/** `GET /account/job-applications/export?job=ID`: the CMS's CSV for one job, passed through and never cached. */
export const handleJobApplicationsExport = async (request: Request, env: JobApplicationsEnv): Promise<Response> => {
  const client = clientFor(env)
  if (!client) return refused(503, 'The account area is not configured.')

  const url = new URL(request.url)
  const jobId = jobParam(url)
  if (!jobId) return refused(404, 'Not found.')

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) {
    return new Response(null, { headers: { ...NO_STORE, location: signInUrl(JOB_APPLICATIONS_PATH) }, status: 303 })
  }

  const result = await exportJobApplicationsCSV(client, token, jobId)
  if (!result.ok) {
    if (result.code === 'not_authenticated') {
      const headers = new Headers({ ...NO_STORE, location: signInUrl(JOB_APPLICATIONS_PATH) })
      for (const cookie of clearSignInCookies({ secure: isSecure(request) })) headers.append('set-cookie', cookie)

      return new Response(null, { headers, status: 303 })
    }
    if (result.code === 'not_found') return refused(404, 'Not found.')
    if (result.code === 'too_many_rows') return refused(413, JOB_APPLICATIONS_NOTICES.too_many_rows)

    return refused(503, JOB_APPLICATIONS_NOTICES.unavailable)
  }

  return new Response(result.csv as BodyInit, {
    headers: {
      ...NO_STORE,
      'content-disposition': `attachment; filename="applications-job-${jobId}.csv"`,
      'content-type': 'text/csv; charset=utf-8',
      'x-content-type-options': 'nosniff',
    },
    status: 200,
  })
}
