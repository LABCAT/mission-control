import type { SignInClient } from '../sign-in'

/**
 * The employer's applications screen (PJ-82, S-052): the applications for one of the
 * organisation's jobs, and their CSV. The CMS (PJ-46) decides who may read a job's applications
 * (the job's organisation, the tenant's staff and super admins; anyone else gets a 404) and signs
 * the CV and cover-letter links, which expire. This forwards the signed-in session and shapes
 * the answer; nothing here names an organisation, so a page cannot ask for another one.
 */

export const JOB_APPLICATIONS_PATH = '/account/job-applications'
export const JOB_APPLICATIONS_EXPORT_PATH = '/account/job-applications/export'

export type JobApplicationsClient = Pick<SignInClient, 'cmsUrl' | 'fetch' | 'siteKey'>

export type ApplicationsFailure = 'not_authenticated' | 'not_found' | 'too_many_rows' | 'unavailable'

export type ApplicationFile = { filename: string; url: string }

export type JobApplication = {
  appliedAt: string
  coverLetter: ApplicationFile | null
  cv: ApplicationFile | null
  email: string
  id: number | string
  message: string
  name: string
  phone: string
}

export type JobApplications = {
  applications: JobApplication[]
  job: { id: number | string | null; title: string }
  linksExpireAt: string
  page: number
  totalDocs: number
  totalPages: number
}

export type JobApplicationsResult = { data: JobApplications; ok: true } | { code: ApplicationsFailure; ok: false }
/** The CSV as bytes: reading it as text would drop the byte-order mark that makes a spreadsheet open it as UTF-8. */
export type JobApplicationsCSVResult = { csv: Uint8Array; ok: true } | { code: ApplicationsFailure; ok: false }

/** A job id is a number or a short token; anything else never reaches a CMS path. */
export const SAFE_JOB_ID = /^[A-Za-z0-9_-]{1,64}$/
const TIMEOUT_MS = 10_000

type Reply = { body: null | Record<string, any>; bytes: Uint8Array; status: number; text: string }

const get = async (client: JobApplicationsClient, token: string, path: string, accept: string): Promise<Reply> => {
  try {
    const response = await (client.fetch ?? fetch)(`${client.cmsUrl.replace(/\/$/, '')}/api/applications/${path}`, {
      headers: { accept, authorization: `Bearer ${token}`, 'x-site-key': client.siteKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const bytes = new Uint8Array(await response.arrayBuffer().catch(() => new ArrayBuffer(0)))
    const text = accept === 'application/json' || !response.ok ? new TextDecoder().decode(bytes) : ''
    let body: Reply['body'] = null
    if (text) {
      try {
        body = JSON.parse(text) as Reply['body']
      } catch {
        body = null
      }
    }
    if (response.ok && accept === 'text/csv' && !(response.headers.get('content-type') ?? '').startsWith('text/csv')) {
      return { body: null, bytes: new Uint8Array(), status: 502, text: '' }
    }

    return { body, bytes, status: response.status, text }
  } catch {
    return { body: null, bytes: new Uint8Array(), status: 0, text: '' }
  }
}

const failureOf = ({ body, status }: Reply): ApplicationsFailure => {
  if (status === 401) return 'not_authenticated'
  // A job the caller may not read is a 404 from the CMS, and a 403 is treated the same way.
  if (status === 403 || status === 404) return 'not_found'
  if (status === 413 && body?.error === 'too_many_rows') return 'too_many_rows'

  return 'unavailable'
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const idOf = (value: unknown): null | number | string =>
  typeof value === 'number' || (typeof value === 'string' && value !== '') ? value : null

/** Only http(s) links are kept, so a value the CMS never meant as a link cannot become a script. */
const fileOf = (value: unknown): ApplicationFile | null => {
  if (!value || typeof value !== 'object') return null
  const { filename, url } = value as Record<string, unknown>
  if (typeof url !== 'string') return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  } catch {
    return null
  }

  return { filename: text(filename) || 'file', url }
}

export const loadJobApplications = async (
  client: JobApplicationsClient,
  token: string,
  jobId: string,
  page = 1,
): Promise<JobApplicationsResult> => {
  if (!SAFE_JOB_ID.test(jobId)) return { code: 'not_found', ok: false }

  const reply = await get(
    client,
    token,
    `for-job/${jobId}?page=${Math.max(1, Math.floor(page) || 1)}&limit=25`,
    'application/json',
  )
  if (reply.status !== 200 || !Array.isArray(reply.body?.docs)) return { code: failureOf(reply), ok: false }

  const docs = reply.body.docs as Record<string, any>[]

  return {
    data: {
      applications: docs.map((doc) => ({
        appliedAt: text(doc.appliedAt),
        coverLetter: fileOf(doc.coverLetter),
        cv: fileOf(doc.cv),
        email: text(doc.applicant?.email),
        id: idOf(doc.id) ?? '',
        message: text(doc.message),
        name: text(doc.applicant?.name),
        phone: text(doc.applicant?.phone),
      })),
      job: { id: idOf(docs[0]?.job?.id), title: text(docs[0]?.job?.title) },
      linksExpireAt: text(reply.body.linksExpireAt),
      page: typeof reply.body.page === 'number' ? reply.body.page : 1,
      totalDocs: typeof reply.body.totalDocs === 'number' ? reply.body.totalDocs : docs.length,
      totalPages: typeof reply.body.totalPages === 'number' ? reply.body.totalPages : 1,
    },
    ok: true,
  }
}

/** The CSV exactly as the CMS wrote it (formulas defused, links signed): never rebuilt here. */
export const exportJobApplicationsCSV = async (
  client: JobApplicationsClient,
  token: string,
  jobId: string,
): Promise<JobApplicationsCSVResult> => {
  if (!SAFE_JOB_ID.test(jobId)) return { code: 'not_found', ok: false }

  const reply = await get(client, token, `for-job/${jobId}/csv`, 'text/csv')

  return reply.status === 200 ? { csv: reply.bytes, ok: true } : { code: failureOf(reply), ok: false }
}

/** What the page says: one place, so the page and the tests agree. */
export const JOB_APPLICATIONS_NOTICES: Record<ApplicationsFailure, string> = {
  not_authenticated: 'Sign in to see applications.',
  not_found: 'We could not find that job in your organisation.',
  too_many_rows: 'This job has too many applications to export at once. Contact support.',
  unavailable: 'We could not load this just now. Try again in a few minutes.',
}
