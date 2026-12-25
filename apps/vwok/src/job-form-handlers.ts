import {
  EMPTY_JOB_FORM,
  JOB_FORM_NOTICES,
  jobPreviewView,
  loadEligiblePlans,
  loadJobForm,
  loadJobPreview,
  removeJobPdf,
  SAFE_ID,
  saveJobForm,
  uploadJobPdf,
  type JobForm,
  type JobFormClient,
  type JobFormProblem,
} from '@mission-control/launchpad/account'
import type { JobDetailView } from '@mission-control/launchpad/jobs/detail'
import { tenantFromSettings } from '@mission-control/launchpad/cms'
import { ACCOUNT_PATH, clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { lexicalToHtml } from '@mission-control/rocketship-payload/richtext'

import { siteTenant } from './brand'
import { cmsFromEnv } from './site'

/**
 * The employer's job form (PJ-82, S-026): create a draft, come back to it, then pick a plan and
 * pay at checkout. The CMS keeps the rules and the draft; these are plain Request to Response
 * functions with the environment passed in, so they run without a Worker and work with
 * JavaScript off. The pages in `pages/account/jobs/` and `pages/account/checkout/plan.astro` are
 * thin wrappers. The form never sends a status, plan, tenant or organisation.
 */
/** The slug of the salary band a volunteer job type defaults to; the CMS's `VOLUNTARY_SALARY_BAND_SLUG` (S-029). */
const VOLUNTARY_SALARY_BAND_SLUG = 'voluntary'

export type JobFormEnv = { CMS_URL?: string; SITE_KEY?: string }

export const NEW_JOB_PATH = '/account/jobs/new'
export const PLAN_CHOICE_PATH = '/account/checkout/plan'
export const editJobPath = (id: number | string): string => `/account/jobs/${encodeURIComponent(String(id))}/edit`
export const previewJobPath = (id: number | string): string => `/account/jobs/${encodeURIComponent(String(id))}/preview`
export const jobPdfPath = (id: number | string): string => `/account/jobs/${encodeURIComponent(String(id))}/pdf`
export const planChoicePath = (id: number | string): string => `${PLAN_CHOICE_PATH}?job=${encodeURIComponent(String(id))}`

const clientFor = (env: JobFormEnv): JobFormClient | null =>
  env.CMS_URL && env.SITE_KEY && siteTenant.slug
    ? { cmsUrl: env.CMS_URL, siteKey: env.SITE_KEY, tenantSlug: siteTenant.slug }
    : null

const isSecure = (request: Request): boolean => new URL(request.url).protocol === 'https:'

export type Option = { id: number | string; name: string }
/** A location with its place in the tree, so the chip picker can group towns under their island (S-030). */
export type LocationOption = Option & { parent: null | number | string }
/** A job type; a volunteer one preselects the Voluntary band (S-029). */
export type TypeOption = Option & { isVolunteer: boolean }
/** A salary band; `voluntary` marks the one a volunteer type defaults to (S-029). */
export type SalaryBandOption = Option & { voluntary: boolean }
export type PlanOption = Option & { currency: string; description: string; durationDays: number; price: number }
export type JobFormOptions = {
  categories: Option[]
  locations: LocationOption[]
  plans: PlanOption[]
  salaryBands: SalaryBandOption[]
  /** The tenant's job form rules (S-028); the defaults when the CMS cannot say. */
  settings: { categoryEditable: boolean; requireCategory: boolean }
  types: TypeOption[]
}

const NO_OPTIONS: JobFormOptions = {
  categories: [],
  locations: [],
  plans: [],
  salaryBands: [],
  settings: { categoryEditable: true, requireCategory: true },
  types: [],
}

const optionOf = (doc: unknown): null | Option => {
  const { id, name } = (doc ?? {}) as { id?: unknown; name?: unknown }

  return (typeof id === 'number' || typeof id === 'string') && typeof name === 'string' && name ? { id, name } : null
}

const present = <T>(values: (null | T)[]): T[] => values.filter((value): value is T => value !== null)

/** What the selects offer. A CMS that cannot be reached gives empty lists, never an error page. */
export const loadJobFormOptions = async (env: JobFormEnv, { plans = false }: { plans?: boolean } = {}): Promise<JobFormOptions> => {
  const cms = cmsFromEnv(env)
  if (!cms) return NO_OPTIONS

  try {
    const [categories, locations, types, salaryBands, planDocs, settings] = await Promise.all([
      plans ? [] : cms.findAll('job-categories', { sort: 'name' }),
      plans ? [] : cms.findAll('locations', { sort: 'name' }),
      plans ? [] : cms.findAll('job-types', { sort: 'name' }),
      plans ? [] : cms.findAll('salary-bands', { sort: 'name' }),
      plans ? cms.findAll('plans', { sort: 'sortOrder' }) : [],
      plans ? null : cms.tenantSettings().catch(() => null),
    ])

    return {
      categories: present(categories.map(optionOf)),
      locations: present(
        locations.map((doc) => {
          const option = optionOf(doc)
          const parent = (doc as { parent?: unknown }).parent
          const parentID = parent && typeof parent === 'object' ? (parent as { id?: unknown }).id : parent

          return option
            ? { ...option, parent: typeof parentID === 'number' || typeof parentID === 'string' ? parentID : null }
            : null
        }),
      ),
      salaryBands: present(
        salaryBands.map((doc) => {
          const option = optionOf(doc)

          return option ? { ...option, voluntary: (doc as { slug?: unknown }).slug === VOLUNTARY_SALARY_BAND_SLUG } : null
        }),
      ),
      settings: {
        categoryEditable: settings?.jobForm?.categoryEditable !== false,
        requireCategory: settings?.jobForm?.requireCategory !== false,
      },
      plans: planDocs.flatMap((doc) => {
        const option = optionOf(doc)
        const { currency, description, durationDays, price } = doc as unknown as Record<string, unknown>

        return option
          ? [{
              ...option,
              currency: typeof currency === 'string' ? currency : '',
              description: typeof description === 'string' ? description : '',
              durationDays: typeof durationDays === 'number' ? durationDays : 0,
              price: typeof price === 'number' ? price : 0,
            }]
          : []
      }),
      types: present(
        types.map((doc) => {
          const option = optionOf(doc)

          return option ? { ...option, isVolunteer: (doc as { isVolunteer?: unknown }).isVolunteer === true } : null
        }),
      ),
    }
  } catch {
    return NO_OPTIONS
  }
}

export type JobFormPage =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { kind: 'forbidden' }
  | { kind: 'not-found' }
  | { kind: 'unavailable' }
  | {
      /** A key of `JOB_FORM_NOTICES` to show above the form. */
      error: null | string
      form: JobForm
      kind: 'ready'
      options: JobFormOptions
      problems: JobFormProblem[]
    }

const redirectTo = (location: string, cookies: string[] = []): JobFormPage => ({ cookies, kind: 'redirect', location })

const FIELDS = [
  'applicationsRecipient', 'companyName', 'companyUrl', 'description', 'displayedSalary', 'howToApply',
  'locationDetails', 'title',
] as const

/** The posted form, read as strings and id lists. The CMS cleans and checks it again. */
const readForm = (form: FormData): Omit<JobForm, 'categoriesLocked' | 'descriptionPlain' | 'id' | 'pdfName' | 'status'> => {
  const text = (name: string): string => {
    const value = form.get(name)

    return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : ''
  }
  const ids = (name: string): string[] =>
    form.getAll(name).filter((value): value is string => typeof value === 'string' && SAFE_ID.test(value))
  const jobType = text('jobType')
  const base = Object.fromEntries(FIELDS.map((name) => [name, text(name)])) as Record<(typeof FIELDS)[number], string>

  return {
    ...base,
    applyOnline: form.get('applyOnline') !== null,
    categories: ids('categories'),
    jobType: SAFE_ID.test(jobType) ? jobType : null,
    location: ids('location'),
    salaryBand: SAFE_ID.test(text('salaryBand')) ? text('salaryBand') : null,
  }
}

/**
 * `/account/jobs/new` and `/account/jobs/{id}/edit`: the page (GET) and its post (POST) in one,
 * so a refused form re-renders with what was typed. A saved form goes on to the plan choice.
 */
export const runJobFormPage = async (request: Request, env: JobFormEnv, id: null | string): Promise<JobFormPage> => {
  const client = clientFor(env)
  if (!client) return { kind: 'unavailable' }
  if (id !== null && !SAFE_ID.test(id)) return { kind: 'not-found' }

  const here = id === null ? NEW_JOB_PATH : editJobPath(id)
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return redirectTo(signInUrl(here))

  const expired = () => redirectTo(signInUrl(here), clearSignInCookies({ secure: isSecure(request) }))
  const options = await loadJobFormOptions(env)

  if (request.method === 'POST') {
    if (!isSameOriginPost(request)) return { kind: 'forbidden' }

    let data: FormData
    try {
      data = await request.formData()
    } catch {
      return { kind: 'forbidden' }
    }

    const input = readForm(data)
    // mission-control: the first step (no id yet) has no "apply on this site" box, so a missing
    // field there is not "off". Reading it as off made every new job unappliable (PJ-71).
    if (id === null) input.applyOnline = true
    const result = await saveJobForm(client, token, { ...input, id })
    if (result.ok) {
      const saved = result.form.id ?? id ?? ''
      // A live job (S-042) is already paid for: its change is live, so back to the dashboard.
      if (id !== null && result.form.status === 'published') return redirectTo(`${ACCOUNT_PATH}?notice=job_updated`)
      // The first step (the basics) makes the draft and moves on to the details; the second goes to the plan.
      return redirectTo(id === null ? editJobPath(saved) : planChoicePath(saved))
    }
    if (result.code === 'not_authenticated') return expired()
    if (result.code === 'not_found') return { kind: 'not-found' }

    // What the CMS knows and the form does not carry: whether the job is live, and its PDF.
    const current = id === null ? null : await loadJobForm(client, token, id)

    return {
      error: result.code,
      form: {
        ...EMPTY_JOB_FORM,
        ...input,
        id,
        ...(current?.ok
          ? { categoriesLocked: current.form.categoriesLocked, pdfName: current.form.pdfName, status: current.form.status }
          : {}),
      },
      kind: 'ready',
      options,
      problems: result.problems,
    }
  }

  if (id === null) return { error: null, form: EMPTY_JOB_FORM, kind: 'ready', options, problems: [] }

  const loaded = await loadJobForm(client, token, id)
  if (loaded.ok) {
    // `?pdf=` is the answer to the PDF form, as a key of the notice table, never text.
    const pdf = new URL(request.url).searchParams.get('pdf')
    const error = pdf && Object.hasOwn(JOB_FORM_NOTICES, pdf) ? pdf : null

    return { error, form: loaded.form, kind: 'ready', options, problems: [] }
  }
  if (loaded.code === 'not_authenticated') return expired()
  if (loaded.code === 'not_found') return { kind: 'not-found' }
  if (loaded.code === 'forbidden') return { kind: 'forbidden' }

  return { kind: 'unavailable' }
}

export type PlanChoicePage =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { kind: 'invalid' }
  | { kind: 'unavailable' }
  | { jobId: string; kind: 'ready'; plans: PlanOption[] }

/** `/account/checkout/plan?job=…`: which plan to pay for. The price comes from checkout, not here. */
export const loadPlanChoice = async (request: Request, env: JobFormEnv): Promise<PlanChoicePage> => {
  if (!clientFor(env)) return { kind: 'unavailable' }

  const jobId = new URL(request.url).searchParams.get('job') ?? ''
  if (!SAFE_ID.test(jobId)) return { kind: 'invalid' }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(planChoicePath(jobId)) }

  // The CMS picks the plans: only those whose category, type and volunteer rules fit this job (S-036).
  const client = clientFor(env)!
  const result = await loadEligiblePlans(client, token, jobId)
  if (result.ok) return { jobId, kind: 'ready', plans: result.plans }
  if (result.code === 'not_authenticated') return { cookies: [], kind: 'redirect', location: signInUrl(planChoicePath(jobId)) }
  if (result.code === 'not_found' || result.code === 'forbidden' || result.code === 'invalid_request') return { kind: 'invalid' }

  return { kind: 'unavailable' }
}


export type JobPreviewPage =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { kind: 'not-found' }
  | { kind: 'unavailable' }
  | { kind: 'ready'; view: JobDetailView }

/**
 * `/account/jobs/{id}/preview` (S-035): the job as the public page shows it, for the signed-in
 * employer's own job. A read, so it works in a view-as session. Never cached, never indexed, and
 * it has no public URL.
 */
export const loadJobPreviewPage = async (request: Request, env: JobFormEnv, id: string): Promise<JobPreviewPage> => {
  const client = clientFor(env)
  if (!client) return { kind: 'unavailable' }
  if (!SAFE_ID.test(id)) return { kind: 'not-found' }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  const here = previewJobPath(id)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(here) }

  const loaded = await loadJobPreview(client, token, id)
  if (!loaded.ok) {
    if (loaded.code === 'not_authenticated') {
      return { cookies: clearSignInCookies({ secure: isSecure(request) }), kind: 'redirect', location: signInUrl(here) }
    }

    return loaded.code === 'not_found' || loaded.code === 'forbidden' ? { kind: 'not-found' } : { kind: 'unavailable' }
  }

  const settings = await cmsFromEnv(env)?.tenantSettings().catch(() => null)
  const view = jobPreviewView({
    job: loaded.job,
    previewPath: here,
    tenant: tenantFromSettings(settings, siteTenant),
    toHtml: lexicalToHtml,
  })

  return view ? { kind: 'ready', view } : { kind: 'not-found' }
}

const refused = (status: number): Response =>
  new Response(null, { headers: { 'cache-control': 'private, no-store' }, status })

/** A PDF is at most 10 MB (as every document is); the body is checked by its declared size before it is read. */
const PDF_BODY_MAX_BYTES = 10 * 1024 * 1024 + 256 * 1024

/**
 * `POST /account/jobs/{id}/pdf` (S-034): attach, replace or remove the PDF of a draft. Same
 * origin only. The CMS decides everything (own draft, a real PDF, the size); this forwards the
 * file and answers with a 303 back to the form and a `pdf` key, never text.
 */
export const handleJobPdf = async (request: Request, env: JobFormEnv, id: string): Promise<Response> => {
  const client = clientFor(env)
  if (!client) return refused(503)
  if (!SAFE_ID.test(id)) return refused(404)
  if (!isSameOriginPost(request)) return refused(403)

  const headers = (location: string, cookies: string[] = []): Response => {
    const response = new Response(null, {
      headers: { 'cache-control': 'private, no-store', location, 'referrer-policy': 'no-referrer' },
      status: 303,
    })
    for (const cookie of cookies) response.headers.append('set-cookie', cookie)

    return response
  }
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  const back = (key: string) => headers(`${editJobPath(id)}?pdf=${key}`)
  if (!token) return headers(signInUrl(editJobPath(id)))

  const declared = request.headers.get('content-length')?.trim()
  if (!declared || !/^\d+$/.test(declared) || Number(declared) > PDF_BODY_MAX_BYTES) return back('invalid_job')

  let data: FormData
  try {
    data = await request.formData()
  } catch {
    return refused(403)
  }

  const file = data.get('pdf')
  const result =
    data.get('remove') !== null
      ? await removeJobPdf(client, token, id)
      : file instanceof File
        ? await uploadJobPdf(client, token, id, file)
        : null
  if (!result) return back('invalid_job')
  if (result.ok) return back(data.get('remove') !== null ? 'pdf_removed' : 'pdf_saved')
  if (result.code === 'not_authenticated') {
    return headers(signInUrl(editJobPath(id)), clearSignInCookies({ secure: isSecure(request) }))
  }

  return back(result.code === 'not_found' ? 'not_found' : result.code === 'view_as_blocked' ? 'view_as_blocked' : 'invalid_job')
}
