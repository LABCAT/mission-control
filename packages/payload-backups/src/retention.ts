/** 7 daily, 4 weekly, 12 monthly (UTC). A run is kept if any tier keeps it. */
export type RetentionPolicy = { daily: number; monthly: number; weekly: number }
export const DEFAULT_RETENTION: RetentionPolicy = { daily: 7, monthly: 12, weekly: 4 }

const day = (date: Date) => date.toISOString().slice(0, 10)
const month = (date: Date) => date.toISOString().slice(0, 7)
/** ISO week (Monday start), as `YYYY-Www`. */
const week = (date: Date) => {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const dayNumber = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - dayNumber)
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1)
  const number = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7)

  return `${d.getUTCFullYear()}-W${String(number).padStart(2, '0')}`
}

export type RetentionRun = { at: Date; id: string }

/** Ids to keep: the newest run of each of the latest N days, ISO weeks and months. */
export const selectRetained = (runs: RetentionRun[], policy: RetentionPolicy = DEFAULT_RETENTION): Set<string> => {
  const keep = new Set<string>()
  const newestFirst = [...runs].sort((a, b) => b.at.getTime() - a.at.getTime())

  for (const [bucket, count] of [
    [day, policy.daily],
    [week, policy.weekly],
    [month, policy.monthly],
  ] as const) {
    const seen = new Set<string>()
    for (const run of newestFirst) {
      const key = bucket(run.at)
      if (seen.has(key)) continue
      if (seen.size >= count) break
      seen.add(key)
      keep.add(run.id)
    }
  }

  return keep
}
