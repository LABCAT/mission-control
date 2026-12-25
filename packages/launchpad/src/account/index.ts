import type { ViewAsClient } from '../view-as'

/**
 * What the account page offers a user (PJ-145). A seeker sees the seeker pages, an employer sees
 * the organisation and job pages, and a user whose role is unknown or is staff (previewing, or a
 * session the CMS gave no role) sees both, so nothing is hidden by a guess. This only chooses what
 * to show: every page and endpoint keeps its own access check.
 */
export const accountSections = (role: null | string | undefined): { employer: boolean; seeker: boolean } => ({
  employer: role !== 'seeker',
  seeker: role !== 'employer',
})

/**
 * Job actions on the employer dashboard (PJ-82). The business rules (who may end, cancel or
 * relist a job, and from which status) live in the CMS (PJ-33); this only forwards the signed-in
 * session's request and turns the answer into something a page can show.
 */
export type JobAction = 'cancel' | 'end-early' | 'relist'

export const JOB_ACTIONS: readonly JobAction[] = ['end-early', 'cancel', 'relist']

export const isJobAction = (value: unknown): value is JobAction =>
  typeof value === 'string' && (JOB_ACTIONS as readonly string[]).includes(value)

/** What a relist answers with: the new draft and its plan, ready to send to the checkout endpoint. */
export type CheckoutInput = { jobId: number | string; planId: number | string }

const idOf = (value: unknown): null | number | string =>
  typeof value === 'number' || (typeof value === 'string' && value !== '') ? value : null

export type JobActionResult =
  | { changed: boolean; checkoutInput: CheckoutInput | null; checkoutUrl: null | string; ok: true }
  | { code: JobActionFailure; ok: false }

export type JobActionFailure =
  | 'end_early_disabled'
  | 'invalid_request'
  | 'invalid_status'
  | 'not_authenticated'
  | 'not_found'
  | 'unavailable'
  | 'view_as_blocked'

const KNOWN_FAILURES: readonly string[] = ['end_early_disabled', 'invalid_status', 'not_found', 'view_as_blocked']

/** A job id is a number or a short token; anything else never reaches the CMS (no path tricks). */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

export type JobActionClient = Pick<ViewAsClient, 'cmsUrl' | 'fetch' | 'siteKey'> & {
  /** The resolved jobs collection slug. The plugin option (PJ-80) is the source; `jobs` is its default. */
  jobsSlug?: string
}

export const runJobAction = async (
  client: JobActionClient,
  token: string,
  jobId: string,
  action: JobAction,
): Promise<JobActionResult> => {
  if (!SAFE_ID.test(jobId)) return { code: 'invalid_request', ok: false }

  let response: Response
  try {
    response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/${encodeURIComponent(client.jobsSlug ?? 'jobs')}/${jobId}/${action}`,
      { headers: { authorization: `Bearer ${token}`, 'x-site-key': client.siteKey }, method: 'POST' },
    )
  } catch {
    return { code: 'unavailable', ok: false }
  }

  const body = (await response.json().catch(() => null)) as null | Record<string, any>
  if (response.ok) {
    return {
      changed: body?.changed !== false,
      checkoutInput: (() => {
        const jobId = idOf(body?.checkoutInput?.jobId)
        const planId = idOf(body?.checkoutInput?.planId)

        return jobId !== null && planId !== null ? { jobId, planId } : null
      })(),
      checkoutUrl: typeof body?.checkoutUrl === 'string' ? body.checkoutUrl : null,
      ok: true,
    }
  }
  // The CMS answers `end_early_disabled` with a 403, so its own code is read before the status.
  const code = body?.error?.code
  if (typeof code === 'string' && KNOWN_FAILURES.includes(code)) return { code: code as JobActionFailure, ok: false }
  if (response.status === 401 || response.status === 403) return { code: 'not_authenticated', ok: false }
  if (response.status === 404) return { code: 'not_found', ok: false }

  return { code: response.status === 400 ? 'invalid_request' : 'unavailable', ok: false }
}

/** What the dashboard says after an action: one place, so the page and the tests agree. */
export const JOB_ACTION_NOTICES: Record<string, string> = {
  cancel: 'The job was cancelled.',
  checkout: 'Your order was placed.',
  checkout_pending:
    'Your order was placed. Your job is not live yet: it goes live once a site manager approves it or the invoice is paid, as this site requires.',
  checkout_waiting: 'Your order was placed. It is waiting for the owner of your organisation to approve it.',
  'end-early': 'The job has ended.',
  end_early_disabled: 'This site does not allow ending a job early.',
  invalid_request: 'That request was not valid.',
  invalid_status: 'That job cannot be changed from its current status.',
  not_found: 'We could not find that job.',
  relist: 'The job was copied to a new draft.',
  job_updated: 'Your changes are saved and live.',
  unavailable: 'Something went wrong. Try again in a few minutes.',
  view_as_blocked: 'Jobs cannot be changed while viewing as a user.',
}

/** One row of the employer's jobs list: only what the page shows. The CMS (PJ-82) filters by organisation and tenant. */
export type AccountJob = {
  actions: JobAction[]
  /** The job form may open it: a draft, or a live job when the site lets employers edit one (S-042). */
  editable?: boolean
  expiresAt: null | string
  id: number | string
  /** A draft's plan, so it can be paid for on the checkout page; null for any other job. */
  planId?: null | number | string
  publishedAt: null | string
  /** Why a site manager sent this draft back (S-116). */
  rejectionReason?: null | string
  status: null | string
  title: null | string
}

export type AccountJobs = { jobs: AccountJob[]; organisation: { id: number | string; name: null | string }; truncated: boolean }

export type AccountHistoryEntry = {
  at: string
  balance: number
  delta: null | number
  event: string
  job: null | { id: number | string; status: null | string; title: null | string }
  kind: 'credit' | 'job' | 'order'
  order: null | { currency: null | string; id: number | string; status: null | string; total: null | number }
}

export type AccountHistory = {
  entries: AccountHistoryEntry[]
  totals: { balance: number; creditsIn: number; creditsOut: number }
}

export type AccountReadFailure = 'forbidden' | 'not_authenticated' | 'not_found' | 'unavailable'

export type AccountRead<T> = { data: T; ok: true } | { code: AccountReadFailure; ok: false }

export type AccountReadClient = Pick<ViewAsClient, 'cmsUrl' | 'fetch' | 'siteKey' | 'tenantSlug'>

const readAccount = async <T>(
  client: AccountReadClient,
  token: string,
  path: string,
  valid: (body: unknown) => body is T,
): Promise<AccountRead<T>> => {
  let response: Response
  try {
    response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/tenants/${encodeURIComponent(client.tenantSlug)}/account/${path}`,
      { headers: { authorization: `Bearer ${token}`, 'x-site-key': client.siteKey }, method: 'GET' },
    )
  } catch {
    return { code: 'unavailable', ok: false }
  }

  if (response.ok) {
    const body = await response.json().catch(() => null)

    return valid(body) ? { data: body, ok: true } : { code: 'unavailable', ok: false }
  }
  if (response.status === 401) return { code: 'not_authenticated', ok: false }
  if (response.status === 403) return { code: 'forbidden', ok: false }
  if (response.status === 404) return { code: 'not_found', ok: false }

  return { code: 'unavailable', ok: false }
}

const isRecord = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null

/** The signed-in employer's organisation and jobs. A shape the page cannot trust is `unavailable`. */
export const loadAccountJobs = (client: AccountReadClient, token: string): Promise<AccountRead<AccountJobs>> =>
  readAccount(
    client,
    token,
    'jobs',
    (body): body is AccountJobs =>
      isRecord(body) && Array.isArray(body.jobs) && isRecord(body.organisation) && body.jobs.every(isRecord),
  )

/** The organisation's orders, credit movements and job events, with a running balance. */
export const loadAccountHistory = (client: AccountReadClient, token: string): Promise<AccountRead<AccountHistory>> =>
  readAccount(
    client,
    token,
    'history',
    (body): body is AccountHistory =>
      isRecord(body) && Array.isArray(body.entries) && body.entries.every(isRecord) && isRecord(body.totals),
  )

/** One of the organisation's orders, as the member sees it (S-069). */
export type AccountOrder = {
  couponCode: null | string
  createdAt: null | string
  currency: null | string
  discount: null | number
  id: number | string
  jobs: { id: number | string; status: null | string; title: null | string }[]
  paymentMethod: null | string
  status: null | string
  subtotal: null | number
  tax: null | number
  total: null | number
}

/** Where the history sends a reader for an order or a job (S-069): the order page and the job preview. */
export const accountOrderPath = (id: number | string): string => `/account/orders/${encodeURIComponent(String(id))}`
export const accountJobPath = (id: number | string): string => `/account/jobs/${encodeURIComponent(String(id))}/preview`

/** The links a history row carries: its order, then its job. A job with no title is "Job {id}". */
export const historyEntryLinks = (entry: Pick<AccountHistoryEntry, 'job' | 'order'>): { href: string; label: string }[] => [
  ...(entry.order ? [{ href: accountOrderPath(entry.order.id), label: `Order ${entry.order.id}` }] : []),
  ...(entry.job ? [{ href: accountJobPath(entry.job.id), label: entry.job.title || `Job ${entry.job.id}` }] : []),
]

/** One order of the signed-in employer's organisation. Another organisation's order is `not_found`. */
export const loadAccountOrder = async (
  client: AccountReadClient,
  token: string,
  id: number | string,
): Promise<AccountRead<AccountOrder>> => {
  const read = await readAccount(
    client,
    token,
    `orders/${encodeURIComponent(String(id))}`,
    (body): body is { order: AccountOrder } => isRecord(body) && isRecord(body.order) && Array.isArray(body.order.jobs),
  )

  return read.ok ? { data: read.data.order, ok: true } : read
}

export * from './checkout'

export * from './job-form'
export * from './job-preview'
export * from './organisation'
