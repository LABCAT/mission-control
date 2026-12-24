/**
 * The employer's job form (PJ-82, S-026): the rules for turning what a plain HTML form sends
 * into a job draft and back. Pure, so it is tested without a database.
 *
 * The form is plain HTML, so it works with JavaScript off. A job's description is Lexical JSON
 * when the host has an editor (`job-description.ts` converts the small markup the form teaches,
 * S-027), and a textarea when it has none.
 */

type ID = number | string

const MAX = { companyName: 200, description: 20_000, howToApply: 5_000, locationDetails: 500, salary: 200, title: 200, url: 500 }

/** What the form may set. Nothing else reaches the job: not the status, plan, order or dates. */
export type JobFormInput = {
  applicationsRecipient: null | string
  applyOnline: boolean
  categories: ID[]
  companyName: null | string
  companyUrl: null | string
  description: string
  displayedSalary: null | string
  howToApply: null | string
  jobType: ID | null
  location: ID[]
  locationDetails: null | string
  /** The band the employer chose; null leaves it to the type's default (S-029). */
  salaryBand: ID | null
  title: string
}

export type JobFormProblem = { field: string; message: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const isID = (value: unknown): value is ID =>
  (typeof value === 'number' && Number.isInteger(value) && value > 0) ||
  (typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value))

const clean = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : ''

const orNull = (value: string): null | string => (value === '' ? null : value)

/** A form sends ids as text; the CMS's ids are numbers, and a relationship rejects `'3'` for `3`. */
const asID = (value: ID): ID => (typeof value === 'string' && /^[0-9]+$/.test(value) ? Number(value) : value)

const ids = (value: unknown, limit: number): ID[] =>
  Array.isArray(value) ? [...new Set(value.filter(isID).map(asID))].slice(0, limit) : []

/**
 * Read and check a form body. The title and the job type are required, and so is a category
 * when the tenant says so (`requireCategory`, S-028); everything else is optional while the job
 * is a draft (checkout and moderation decide what a listing needs). A bad value is reported by
 * field, never silently dropped.
 */
export const parseJobForm = (
  body: Record<string, unknown>,
  { requireCategory = false }: { requireCategory?: boolean } = {},
): { input: JobFormInput; problems: JobFormProblem[] } => {
  const problems: JobFormProblem[] = []
  const title = clean(body.title, MAX.title).replace(/\s+/g, ' ')
  if (!title) problems.push({ field: 'title', message: 'Enter a job title.' })

  const recipient = clean(body.applicationsRecipient, 254).toLowerCase()
  if (recipient && !EMAIL.test(recipient)) {
    problems.push({ field: 'applicationsRecipient', message: 'Enter a valid email address.' })
  }

  const companyUrl = clean(body.companyUrl, MAX.url)
  if (companyUrl && !/^https?:\/\/[^\s]+$/i.test(companyUrl)) {
    problems.push({ field: 'companyUrl', message: 'Enter a web address starting with http:// or https://.' })
  }

  const jobType = body.jobType === null || body.jobType === undefined || body.jobType === '' ? null : body.jobType
  if (jobType === null) problems.push({ field: 'jobType', message: 'Choose a job type.' })
  else if (!isID(jobType)) problems.push({ field: 'jobType', message: 'Choose a job type from the list.' })

  const salaryBand = body.salaryBand === null || body.salaryBand === undefined || body.salaryBand === '' ? null : body.salaryBand
  if (salaryBand !== null && !isID(salaryBand)) problems.push({ field: 'salaryBand', message: 'Choose a salary band from the list.' })

  const categories = ids(body.categories, 20)
  if (requireCategory && categories.length === 0) problems.push({ field: 'categories', message: 'Choose at least one category.' })

  return {
    input: {
      applicationsRecipient: orNull(recipient),
      applyOnline: body.applyOnline !== false,
      categories,
      companyName: orNull(clean(body.companyName, MAX.companyName)),
      companyUrl: orNull(companyUrl),
      description: clean(body.description, MAX.description),
      displayedSalary: orNull(clean(body.displayedSalary, MAX.salary)),
      howToApply: orNull(clean(body.howToApply, MAX.howToApply)),
      jobType: isID(jobType) ? asID(jobType) : null,
      location: ids(body.location, 20),
      locationDetails: orNull(clean(body.locationDetails, MAX.locationDetails)),
      salaryBand: isID(salaryBand) ? asID(salaryBand) : null,
      title,
    },
    problems,
  }
}

export { descriptionToText, textToDescription } from './job-description'
