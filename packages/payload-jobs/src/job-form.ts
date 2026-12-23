/**
 * The employer's job form (PJ-82, S-026): the rules for turning what a plain HTML form sends
 * into a job draft and back. Pure, so it is tested without a database.
 *
 * The form is plain text, so it works with JavaScript off. A job's description is Lexical JSON
 * when the host has an editor (`descriptionToText` and `textToDescription` convert the plain,
 * paragraph-only subset), and a textarea when it has none.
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
 * Read and check a form body. The title is required; everything else is optional while the job
 * is a draft (checkout and moderation decide what a listing needs). A bad value is reported by
 * field, never silently dropped.
 */
export const parseJobForm = (
  body: Record<string, unknown>,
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
  if (jobType !== null && !isID(jobType)) problems.push({ field: 'jobType', message: 'Choose a job type from the list.' })

  return {
    input: {
      applicationsRecipient: orNull(recipient),
      applyOnline: body.applyOnline !== false,
      categories: ids(body.categories, 20),
      companyName: orNull(clean(body.companyName, MAX.companyName)),
      companyUrl: orNull(companyUrl),
      description: clean(body.description, MAX.description),
      displayedSalary: orNull(clean(body.displayedSalary, MAX.salary)),
      howToApply: orNull(clean(body.howToApply, MAX.howToApply)),
      jobType: isID(jobType) ? asID(jobType) : null,
      location: ids(body.location, 20),
      locationDetails: orNull(clean(body.locationDetails, MAX.locationDetails)),
      title,
    },
    problems,
  }
}

// ---------------------------------------------------------------------------------------------
// Description: plain text <-> Lexical

type LexicalNode = { children?: LexicalNode[]; text?: unknown; type?: unknown }

/** Paragraphs are separated by a blank line; a single line break stays a line break. */
export const textToDescription = (text: string): Record<string, unknown> => ({
  root: {
    children: text
      .split(/\n{2,}/)
      .map((paragraph) => paragraph.trim())
      .filter(Boolean)
      .map((paragraph) => ({
        children: paragraph.split('\n').flatMap((line, index) => [
          ...(index > 0 ? [{ type: 'linebreak', version: 1 }] : []),
          ...(line ? [{ detail: 0, format: 0, mode: 'normal', style: '', text: line, type: 'text', version: 1 }] : []),
        ]),
        direction: 'ltr',
        format: '',
        indent: 0,
        textFormat: 0,
        type: 'paragraph',
        version: 1,
      })),
    direction: 'ltr',
    format: '',
    indent: 0,
    type: 'root',
    version: 1,
  },
})

/**
 * The description as the form shows it. `plain` is false when it holds anything a text box
 * cannot keep (headings, lists, links, bold): the form then leaves it as it is unless the person
 * types a new one, so editing the title never flattens a description a site manager formatted.
 */
export const descriptionToText = (description: unknown): { plain: boolean; text: string } => {
  if (typeof description === 'string') return { plain: true, text: description }

  const root = (description as null | { root?: LexicalNode })?.root
  if (!root || !Array.isArray(root.children)) return { plain: true, text: '' }

  let plain = true
  const paragraphs = root.children.map((node) => {
    if (node.type !== 'paragraph' || !Array.isArray(node.children)) {
      plain = false

      return ''
    }

    return node.children
      .map((child) => {
        if (child.type === 'linebreak') return '\n'
        if (child.type === 'text' && typeof child.text === 'string') {
          // Bold, italics and the like live in `format`; a text box would drop them.
          if ((child as { format?: unknown }).format) plain = false

          return child.text
        }
        plain = false

        return ''
      })
      .join('')
  })

  return { plain, text: paragraphs.filter((paragraph) => paragraph !== '').join('\n\n') }
}
