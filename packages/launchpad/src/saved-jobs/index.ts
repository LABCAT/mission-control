/**
 * The site's side of saved jobs (PJ-83): a small typed client for the CMS saved-jobs endpoints
 * (`/api/saved-jobs`, merged in PR #150) and the shaping of the list for the account page.
 *
 * It runs on the server (an Astro route), so the site key and the seeker's session token never
 * reach a browser. Every call sends the site key, which makes the CMS answer for this site's
 * tenant only: a seeker on two sites sees one site's saved jobs on that site.
 */

export const SAVED_JOBS_PATH = '/account/saved'
export const SAVED_JOBS_SAVE_PATH = '/account/saved/save'
export const SAVED_JOBS_REMOVE_PATH = '/account/saved/remove'

export type SavedJobsClient = {
  /** CMS origin. Site config, never request input. */
  cmsUrl: string
  /** The CMS collection slug. Defaults to the plugin's own. */
  collection?: string
  fetch?: typeof fetch
  siteKey: string
}

export type SavedJobDoc = {
  createdAt?: string
  id: number | string
  job?: null | {
    expiresAt?: null | string
    id?: number | string
    slug?: null | string
    status?: null | string
    title?: null | string
  } | number | string
}

export type SavedJobRow = {
  /** The job has closed (not published, or past its end date). Shown with a marker, kept in the list. */
  expired: boolean
  href: null | string
  id: number | string
  jobId: null | number | string
  savedAt: null | string
  title: string
}

export type SavedJobsResult<T> = { ok: true; value: T } | { ok: false; status: number }

const DEFAULT_COLLECTION = 'saved-jobs'
const TIMEOUT_MS = 5_000

const call = async (
  client: SavedJobsClient,
  token: string,
  method: 'DELETE' | 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ body: null | Record<string, any>; status: number }> => {
  const base = `${client.cmsUrl.replace(/\/$/, '')}/api/${encodeURIComponent(client.collection ?? DEFAULT_COLLECTION)}`
  try {
    const response = await (client.fetch ?? fetch)(`${base}${path}`, {
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-site-key': client.siteKey,
      },
      method,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    return { body: (await response.json().catch(() => null)) as null | Record<string, any>, status: response.status }
  } catch {
    // CMS down or slow: the page says "unavailable", it does not break.
    return { body: null, status: 502 }
  }
}

/**
 * Every saved job of the seeker on this site, following the CMS pages to the last one. The CMS
 * has no save cap, so there is no page limit here either: stopping early would return a list
 * that looks complete and hide jobs the seeker could not remove. An empty page ends the loop
 * (a CMS that keeps promising pages cannot hold it forever).
 */
export const listSavedJobs = async (
  client: SavedJobsClient,
  token: string,
): Promise<SavedJobsResult<SavedJobDoc[]>> => {
  const docs: SavedJobDoc[] = []
  for (let page = 1; ; page += 1) {
    const { body, status } = await call(client, token, 'GET', `/?page=${page}`)
    if (status !== 200 || !Array.isArray(body?.docs)) return { ok: false, status }
    docs.push(...(body.docs as SavedJobDoc[]))
    if (body.docs.length === 0 || page >= (typeof body.totalPages === 'number' ? body.totalPages : 1)) break
  }

  return { ok: true, value: docs }
}

/** Saves a job. Saving one that is already saved is fine (the CMS answers with the existing row). */
export const saveJob = async (
  client: SavedJobsClient,
  token: string,
  jobId: number | string,
): Promise<SavedJobsResult<{ id: number | string }>> => {
  const { body, status } = await call(client, token, 'POST', '/', { jobId })

  return (status === 200 || status === 201) && body?.id !== undefined
    ? { ok: true, value: { id: body.id } }
    : { ok: false, status }
}

export const removeSavedJob = async (
  client: SavedJobsClient,
  token: string,
  id: number | string,
): Promise<SavedJobsResult<null>> => {
  const { status } = await call(client, token, 'DELETE', `/${encodeURIComponent(String(id))}`)

  return status === 200 ? { ok: true, value: null } : { ok: false, status }
}

/** Ids are numbers or short slugs of word characters; anything else never reaches the CMS. */
export const parseId = (value: unknown): null | string =>
  typeof value === 'string' && /^[\w-]{1,64}$/.test(value.trim()) ? value.trim() : null

const isClosed = (job: NonNullable<Extract<SavedJobDoc['job'], object>>, now: Date): boolean => {
  if (job.status !== undefined && job.status !== 'published') return true

  return typeof job.expiresAt === 'string' && Date.parse(job.expiresAt) <= now.getTime()
}

/**
 * The account list: newest first (the CMS order), each job linked, and closed ones marked. A job
 * the seeker can no longer read (deleted, or not populated) is kept as a closed row with a
 * neutral title, so the seeker can still remove it.
 */
export const savedJobRows = (docs: SavedJobDoc[], now: Date = new Date()): SavedJobRow[] =>
  docs.map((doc) => {
    const job = typeof doc.job === 'object' && doc.job !== null ? doc.job : null
    const slug = job?.slug?.trim()

    return {
      expired: job === null ? true : isClosed(job, now),
      href: slug ? `/jobs/${encodeURIComponent(slug)}` : null,
      id: doc.id,
      jobId: job?.id ?? (typeof doc.job === 'number' || typeof doc.job === 'string' ? doc.job : null),
      savedAt: doc.createdAt ?? null,
      title: job?.title?.trim() || 'Job no longer available',
    }
  })
