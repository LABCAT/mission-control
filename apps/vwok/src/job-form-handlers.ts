import {
  EMPTY_JOB_FORM,
  loadJobForm,
  SAFE_ID,
  saveJobForm,
  type JobForm,
  type JobFormClient,
  type JobFormProblem,
} from '@mission-control/launchpad/account'
import { clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'
import { cmsFromEnv } from './site'

/**
 * The employer's job form (PJ-82, S-026): create a draft, come back to it, then pick a plan and
 * pay at checkout. The CMS keeps the rules and the draft; these are plain Request to Response
 * functions with the environment passed in, so they run without a Worker and work with
 * JavaScript off. The pages in `pages/account/jobs/` and `pages/account/checkout/plan.astro` are
 * thin wrappers. The form never sends a status, plan, tenant or organisation.
 */
export type JobFormEnv = { CMS_URL?: string; SITE_KEY?: string }

export const NEW_JOB_PATH = '/account/jobs/new'
export const PLAN_CHOICE_PATH = '/account/checkout/plan'
export const editJobPath = (id: number | string): string => `/account/jobs/${encodeURIComponent(String(id))}/edit`
export const planChoicePath = (id: number | string): string => `${PLAN_CHOICE_PATH}?job=${encodeURIComponent(String(id))}`

const clientFor = (env: JobFormEnv): JobFormClient | null =>
  env.CMS_URL && env.SITE_KEY && siteTenant.slug
    ? { cmsUrl: env.CMS_URL, siteKey: env.SITE_KEY, tenantSlug: siteTenant.slug }
    : null

const isSecure = (request: Request): boolean => new URL(request.url).protocol === 'https:'

export type Option = { id: number | string; name: string }
export type PlanOption = Option & { currency: string; description: string; durationDays: number; price: number }
export type JobFormOptions = { categories: Option[]; locations: Option[]; plans: PlanOption[]; types: Option[] }

const NO_OPTIONS: JobFormOptions = { categories: [], locations: [], plans: [], types: [] }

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
    const [categories, locations, types, planDocs] = await Promise.all([
      plans ? [] : cms.findAll('job-categories', { sort: 'name' }),
      plans ? [] : cms.findAll('locations', { sort: 'name' }),
      plans ? [] : cms.findAll('job-types', { sort: 'name' }),
      plans ? cms.findAll('plans', { sort: 'sortOrder' }) : [],
    ])

    return {
      categories: present(categories.map(optionOf)),
      locations: present(locations.map(optionOf)),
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
      types: present(types.map(optionOf)),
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
const readForm = (form: FormData): Omit<JobForm, 'descriptionPlain' | 'id'> => {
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
      // The first step (the basics) makes the draft and moves on to the details; the second goes to the plan.
      return redirectTo(id === null ? editJobPath(saved) : planChoicePath(saved))
    }
    if (result.code === 'not_authenticated') return expired()
    if (result.code === 'not_found') return { kind: 'not-found' }

    return {
      error: result.code,
      form: { ...EMPTY_JOB_FORM, ...input, id },
      kind: 'ready',
      options,
      problems: result.problems,
    }
  }

  if (id === null) return { error: null, form: EMPTY_JOB_FORM, kind: 'ready', options, problems: [] }

  const loaded = await loadJobForm(client, token, id)
  if (loaded.ok) return { error: null, form: loaded.form, kind: 'ready', options, problems: [] }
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

  const { plans } = await loadJobFormOptions(env, { plans: true })

  return { jobId, kind: 'ready', plans }
}

