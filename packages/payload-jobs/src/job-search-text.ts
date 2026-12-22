import type { CollectionBeforeChangeHook } from 'payload'

/**
 * The plain text of a job's description, kept in `descriptionText` so the listing's keyword
 * search can match it (S-013). The description is Lexical JSON, which Postgres can't `ilike`.
 *
 * The same rule is written in SQL in the migration that backfilled existing rows, so keep them
 * together: the text of each `children` array is its direct text nodes joined with nothing
 * (formatting splits a word into several nodes), the arrays are taken in document order and
 * joined with one space, and runs of whitespace collapse.
 */

export const JOB_SEARCH_TEXT_FIELD = 'descriptionText'

type Node = { children?: unknown; text?: unknown }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const collect = (node: unknown, parts: string[]): void => {
  if (!isRecord(node)) return
  const { children } = node as Node
  if (!Array.isArray(children)) return
  const own = children.map((child) => (isRecord(child) && typeof child.text === 'string' ? child.text : '')).join('')
  if (own) parts.push(own)
  for (const child of children) collect(child, parts)
}

/** The searchable text of a Lexical value, or of a plain-text description. */
export const descriptionToSearchText = (description: unknown): string => {
  if (typeof description === 'string') return description.replace(/\s+/g, ' ').trim()
  if (!isRecord(description)) return ''
  const parts: string[] = []
  collect(description.root, parts)
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

// A Lexical value always has a `root`; an object without one is a locale map (`locale: 'all'`).
const isLocaleMap = (value: unknown): value is Record<string, unknown> => isRecord(value) && !('root' in value)

/**
 * Keeps `descriptionText` in step with the description on every write that sets one. A write that
 * leaves the description alone leaves the text alone. The text is never taken from the request:
 * whatever a client sends for it is replaced.
 */
export const jobSearchText: CollectionBeforeChangeHook = ({ data }) => {
  if (!data) return data
  if (!Object.prototype.hasOwnProperty.call(data, 'description')) {
    if (!Object.prototype.hasOwnProperty.call(data, JOB_SEARCH_TEXT_FIELD)) return data
    const { [JOB_SEARCH_TEXT_FIELD]: _ignored, ...rest } = data
    return rest
  }
  const description: unknown = data.description
  const text = isLocaleMap(description)
    ? Object.fromEntries(Object.entries(description).map(([locale, value]) => [locale, descriptionToSearchText(value)]))
    : descriptionToSearchText(description)
  return { ...data, [JOB_SEARCH_TEXT_FIELD]: text }
}
