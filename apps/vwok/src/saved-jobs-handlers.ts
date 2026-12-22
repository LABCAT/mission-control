import {
  listSavedJobs,
  parseId,
  removeSavedJob,
  SAVED_JOBS_PATH,
  saveJob,
  savedJobRows,
  type SavedJobRow,
  type SavedJobsClient,
} from '@mission-control/launchpad/saved-jobs'
import { safeReturnPath, signInUrl } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

/**
 * Saved jobs on the site (PJ-83): the save and remove form posts, and the data behind the
 * `/account/saved` page. Plain Request to Response functions with the environment passed in, so
 * they run without a Worker and the pages work with JavaScript off. The Astro files in `pages/`
 * are thin wrappers.
 *
 * The seeker is whoever holds the `mc_session` cookie, and the CMS decides what that means: it
 * only ever answers with that seeker's own saved jobs on this site's tenant. Nothing here picks
 * a user or a tenant, and no id or token appears in a URL.
 */
export type SavedJobsEnv = { CMS_URL?: string; SITE_KEY?: string }

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }

export const clientFor = (env: SavedJobsEnv): null | SavedJobsClient =>
  env.CMS_URL?.trim() && env.SITE_KEY?.trim() ? { cmsUrl: env.CMS_URL.trim(), siteKey: env.SITE_KEY.trim() } : null

const redirect = (location: string): Response =>
  new Response(null, { headers: { ...NO_STORE, location }, status: 303 })

const refused = (status: number, message: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${message}</title><p>${message}</p>`,
    { headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' }, status },
  )

const withError = (error: string): string => `${SAVED_JOBS_PATH}?error=${error}`

const field = (form: FormData, name: string): unknown => form.get(name)

const readForm = async (request: Request): Promise<FormData | null> => {
  try {
    return await request.formData()
  } catch {
    return null
  }
}

/** "Save this job": the form on a job page. A guest goes to sign in and comes back to the job. */
export const handleSave = async (request: Request, env: SavedJobsEnv): Promise<Response> => {
  if (!isSameOriginPost(request)) return refused(403, 'This request is not allowed.')

  const client = clientFor(env)
  if (!client) return refused(503, 'Saved jobs are not available right now.')

  const form = await readForm(request)
  const jobId = form ? parseId(field(form, 'jobId')) : null
  if (!form || !jobId) return refused(400, 'This request is not valid.')

  const returnTo = safeReturnPath(field(form, 'returnTo'))
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return redirect(signInUrl(returnTo))

  const result = await saveJob(client, token, jobId)
  if (result.ok) return redirect(SAVED_JOBS_PATH)

  // The CMS no longer accepts the session: sign in again, then come back to the job.
  if (result.status === 401) return redirect(signInUrl(returnTo))
  if (result.status === 403) return redirect(withError('seekers_only'))
  if (result.status === 404) return redirect(withError('not_found'))
  if (result.status === 409) return redirect(withError('limit_reached'))

  return redirect(withError('unavailable'))
}

/** "Remove": the form beside each saved job. */
export const handleRemove = async (request: Request, env: SavedJobsEnv): Promise<Response> => {
  if (!isSameOriginPost(request)) return refused(403, 'This request is not allowed.')

  const client = clientFor(env)
  if (!client) return refused(503, 'Saved jobs are not available right now.')

  const form = await readForm(request)
  const id = form ? parseId(field(form, 'id')) : null
  if (!form || !id) return refused(400, 'This request is not valid.')

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return redirect(signInUrl(SAVED_JOBS_PATH))

  const result = await removeSavedJob(client, token, id)
  if (result.ok) return redirect(SAVED_JOBS_PATH)
  if (result.status === 401) return redirect(signInUrl(SAVED_JOBS_PATH))
  // Already gone (a second tab, or another seeker's id): the list is the answer either way.
  if (result.status === 404) return redirect(SAVED_JOBS_PATH)

  return redirect(withError('unavailable'))
}

export type SavedPage =
  | { kind: 'redirect'; location: string }
  | { kind: 'rows'; rows: SavedJobRow[] }
  | { kind: 'seekers-only' }
  | { kind: 'unavailable' }

/** What `/account/saved` shows: the seeker's list, or where to go to sign in. */
export const loadSavedPage = async (request: Request, env: SavedJobsEnv): Promise<SavedPage> => {
  const client = clientFor(env)
  if (!client) return { kind: 'unavailable' }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { kind: 'redirect', location: signInUrl(SAVED_JOBS_PATH) }

  const result = await listSavedJobs(client, token)
  if (result.ok) return { kind: 'rows', rows: savedJobRows(result.value) }
  if (result.status === 401) return { kind: 'redirect', location: signInUrl(SAVED_JOBS_PATH) }
  if (result.status === 403) return { kind: 'seekers-only' }

  return { kind: 'unavailable' }
}

/**
 * `GET /account/saved/ids`: the ids of the seeker's saved jobs on this site, so the save buttons
 * on cached pages can show "Saved". Ids only, never cached. A guest or a dead session gets an
 * empty list (the button just stays "Save").
 */
export const handleSavedIds = async (request: Request, env: SavedJobsEnv): Promise<Response> => {
  const empty = () => Response.json({ ids: [] }, { headers: NO_STORE })
  const client = clientFor(env)
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!client || !token) return empty()

  const result = await listSavedJobs(client, token)
  if (!result.ok) return empty()

  const ids = savedJobRows(result.value).flatMap((row) => (row.jobId === null ? [] : [String(row.jobId)]))

  return Response.json({ ids }, { headers: NO_STORE })
}
