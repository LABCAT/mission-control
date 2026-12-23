/**
 * Recently viewed jobs, kept only in this browser. There is no server store, no account sync
 * and no cookie: a visitor who clears site data gets an empty list, which is the point.
 *
 * The module is deliberately framework-free and runs in any browser. Every storage access is
 * guarded, so private modes and disabled storage simply make the feature do nothing.
 */

/** localStorage key. The value is a JSON array of job ids, newest first. */
export const VIEWED_JOBS_KEY = 'lp:viewed-jobs'

/** Keep a short history: enough to be useful, small enough for a 5 KB storage quota. */
export const VIEWED_JOBS_LIMIT = 20

const storage = (): Storage | undefined => {
  try {
    return globalThis.localStorage
  } catch {
    // Some browsers throw on merely touching `localStorage` in private mode.
    return undefined
  }
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** Read the stored ids, newest first, ignoring malformed data. Never throws. */
const read = (): string[] => {
  try {
    const raw = storage()?.getItem(VIEWED_JOBS_KEY)
    if (!raw) return []

    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []

    // Dedupe here too: another tab (or an older version) may have written duplicates.
    return [...new Set(parsed.filter(isId))].slice(0, VIEWED_JOBS_LIMIT)
  } catch {
    return []
  }
}

/** Persist the ids. A full or unavailable store is a no-op, never a page error. */
const write = (ids: string[]): void => {
  try {
    storage()?.setItem(VIEWED_JOBS_KEY, JSON.stringify(ids))
  } catch {
    // Quota exceeded, storage disabled, private mode: the feature is optional.
  }
}

/** localStorage key for what the "Recently viewed" list shows: title and path by job id. */
export const VIEWED_JOBS_ENTRIES_KEY = 'lp:viewed-jobs:entries'

/** A job as the "Recently viewed" list draws it. Kept in the browser, so the list needs no request. */
export type ViewedJobEntry = { id: string; title: string; url: string }

/**
 * A path on this site only: the value comes from storage, so it is never trusted as a link.
 * Browsers drop tabs and newlines inside a URL (`/<tab>/evil.example` becomes `//evil.example`),
 * so control characters, spaces and backslashes are refused outright, and where a page exists
 * the resolved link must still be on its own origin.
 */
const isSitePath = (value: unknown): value is string => {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f\\]/.test(value)) return false

  const origin = (globalThis as { location?: { origin?: string } }).location?.origin
  if (!origin || origin === 'null') return true

  try {
    return new URL(value, origin).origin === origin
  } catch {
    return false
  }
}

const storedEntries = (): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(VIEWED_JOBS_ENTRIES_KEY) ?? 'null')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * Record a job as viewed, moving it to the front and keeping the last 20. `entry` is what the
 * list will show for it; without one the job still counts as viewed (the card's pill) but is not
 * listed. The entry is checked when it is read back, not here: storage is the untrusted side.
 */
export const record = (jobId: string, entry?: { title: string; url: string }): void => {
  if (!isId(jobId)) return

  const kept = [jobId, ...read().filter((id) => id !== jobId)].slice(0, VIEWED_JOBS_LIMIT)
  write(kept)

  const known = storedEntries()
  if (entry) known[jobId] = { title: entry.title, url: entry.url }
  // Entries follow the ids, so a job that left the history takes its title with it.
  try {
    storage()?.setItem(
      VIEWED_JOBS_ENTRIES_KEY,
      JSON.stringify(Object.fromEntries(kept.filter((id) => known[id]).map((id) => [id, known[id]]))),
    )
  } catch {
    // As for the ids: optional.
  }
}

/** The most recently viewed job ids, newest first. `limit` only narrows the stored list. */
export const list = (limit = VIEWED_JOBS_LIMIT): string[] =>
  limit > 0 ? read().slice(0, limit) : []

/** The most recently viewed jobs this browser has a title for, newest first. */
export const entries = (limit = VIEWED_JOBS_LIMIT): ViewedJobEntry[] => {
  const known = storedEntries()

  return list(VIEWED_JOBS_LIMIT)
    .flatMap((id): ViewedJobEntry[] => {
      const { title, url } = (known[id] ?? {}) as { title?: unknown; url?: unknown }
      return typeof title === 'string' && title.trim() && isSitePath(url) ? [{ id, title, url }] : []
    })
    .slice(0, Math.max(0, limit))
}

/** Whether this browser has recorded the job as viewed. */
export const has = (jobId: string): boolean => isId(jobId) && read().includes(jobId)
