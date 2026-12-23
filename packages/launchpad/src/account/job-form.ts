import type { ViewAsClient } from '../view-as'
import { SAFE_ID } from './checkout'

/**
 * The employer's job form (PJ-82, S-026). The CMS keeps the rules and the draft: this reads a
 * draft to resume it and saves the form, nothing more. The status, plan, tenant and organisation
 * are never sent, so the form cannot set them.
 */

export type JobForm = {
  applicationsRecipient: string
  applyOnline: boolean
  categories: (number | string)[]
  companyName: string
  companyUrl: string
  /** Plain text. `descriptionPlain` is false when the saved description has formatting a text box would flatten. */
  description: string
  descriptionPlain: boolean
  displayedSalary: string
  howToApply: string
  id: null | number | string
  jobType: null | number | string
  location: (number | string)[]
  locationDetails: string
  title: string
}

export const EMPTY_JOB_FORM: JobForm = {
  applicationsRecipient: '',
  applyOnline: true,
  categories: [],
  companyName: '',
  companyUrl: '',
  description: '',
  descriptionPlain: true,
  displayedSalary: '',
  howToApply: '',
  id: null,
  jobType: null,
  location: [],
  locationDetails: '',
  title: '',
}

export type JobFormProblem = { field: string; message: string }

export type JobFormFailure =
  | 'forbidden'
  | 'invalid_job'
  | 'invalid_request'
  | 'not_authenticated'
  | 'not_found'
  | 'rate_limited'
  | 'unavailable'
  | 'view_as_blocked'

export type JobFormClient = Pick<ViewAsClient, 'cmsUrl' | 'fetch' | 'siteKey' | 'tenantSlug'>

type CmsResult = { body: null | Record<string, any>; status: number }

const call = async (
  client: JobFormClient,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<CmsResult> => {
  try {
    const response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/tenants/${encodeURIComponent(client.tenantSlug)}/account/${path}`,
      {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-site-key': client.siteKey },
        method,
      },
    )

    return { body: (await response.json().catch(() => null)) as CmsResult['body'], status: response.status }
  } catch {
    return { body: null, status: 0 }
  }
}

const failureOf = ({ body, status }: CmsResult): JobFormFailure => {
  const code = body?.error?.code
  if (code === 'invalid_job' || code === 'view_as_blocked') return code
  if (status === 401) return 'not_authenticated'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 429) return 'rate_limited'

  return status === 400 ? 'invalid_request' : 'unavailable'
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const idList = (value: unknown): (number | string)[] =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'number' || typeof entry === 'string') : []

const formOf = (job: Record<string, any>): JobForm => ({
  applicationsRecipient: text(job.applicationsRecipient),
  applyOnline: job.applyOnline !== false,
  categories: idList(job.categories),
  companyName: text(job.companyName),
  companyUrl: text(job.companyUrl),
  description: text(job.description),
  descriptionPlain: job.descriptionPlain !== false,
  displayedSalary: text(job.displayedSalary),
  howToApply: text(job.howToApply),
  id: typeof job.id === 'number' || typeof job.id === 'string' ? job.id : null,
  jobType: typeof job.jobType === 'number' || typeof job.jobType === 'string' ? job.jobType : null,
  location: idList(job.location),
  locationDetails: text(job.locationDetails),
  title: text(job.title),
})

export type LoadJobFormResult = { form: JobForm; ok: true } | { code: JobFormFailure; ok: false }

/** One of the organisation's own drafts, to resume it. Anything else is `not_found`. */
export const loadJobForm = async (client: JobFormClient, token: string, id: string): Promise<LoadJobFormResult> => {
  if (!SAFE_ID.test(id)) return { code: 'not_found', ok: false }

  const result = await call(client, token, 'GET', `jobs/${id}`)
  if (result.status !== 200 || !result.body?.job || typeof result.body.job !== 'object') {
    return { code: failureOf(result), ok: false }
  }

  return { form: formOf(result.body.job), ok: true }
}

export type SaveJobFormResult =
  | { form: JobForm; ok: true }
  | { code: JobFormFailure; ok: false; problems: JobFormProblem[] }

/** Create a draft (no id) or save one. The CMS checks it again and answers with the field problems. */
export const saveJobForm = async (
  client: JobFormClient,
  token: string,
  input: Omit<JobForm, 'descriptionPlain' | 'id'> & { id?: null | string },
): Promise<SaveJobFormResult> => {
  if (input.id && !SAFE_ID.test(input.id)) return { code: 'not_found', ok: false, problems: [] }

  const { id, ...fields } = input
  const result = await call(client, token, 'POST', id ? `jobs/${id}` : 'jobs', fields)

  if ((result.status === 200 || result.status === 201) && result.body?.job && typeof result.body.job === 'object') {
    return { form: formOf(result.body.job), ok: true }
  }

  const problems: JobFormProblem[] = Array.isArray(result.body?.error?.problems)
    ? result.body.error.problems.flatMap((problem: Record<string, unknown>) =>
        typeof problem?.field === 'string' && typeof problem.message === 'string'
          ? [{ field: problem.field, message: problem.message }]
          : [],
      )
    : []

  return { code: failureOf(result), ok: false, problems }
}

/** What the form pages say: one place, so the pages and the tests agree. */
export const JOB_FORM_NOTICES: Record<string, string> = {
  forbidden: 'Only employers with an organisation can post jobs.',
  invalid_job: 'Check the form and try again.',
  invalid_request: 'That request was not valid.',
  not_found: 'We could not find that draft. It may already have been paid for.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  unavailable: 'Something went wrong. Try again in a few minutes.',
  view_as_blocked: 'Jobs cannot be changed while viewing as a user.',
}
