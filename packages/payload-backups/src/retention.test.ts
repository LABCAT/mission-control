import { describe, expect, it } from 'vitest'

import { selectRetained } from './retention'

const at = (iso: string, id = iso) => ({ at: new Date(iso), id })

describe('backup retention @S-401', () => {
  it('keeps the newest run of each of the last 7 days, 4 weeks and 12 months, and nothing else', () => {
    // One run a day for 400 days up to 2027-01-15.
    const runs = Array.from({ length: 400 }, (_, i) => {
      const d = new Date(Date.UTC(2027, 0, 15, 14) - i * 86_400_000)

      return { at: d, id: d.toISOString().slice(0, 10) }
    })
    const kept = selectRetained(runs)
    const days = runs.slice(0, 7).map((r) => r.id)
    expect([...kept].filter((id) => days.includes(id))).toHaveLength(7)

    // Mondays (week starts) of the last 4 ISO weeks are not kept; the newest run of each week is.
    // Weeks: 2027-W02 (Jan 11-15, newest = Jan 15, a daily), W01 (Jan 4-10, newest = Jan 10), W53 (Dec 28-Jan 3, newest = Jan 3), W52 (Dec 21-27, newest = Dec 27).
    for (const id of ['2027-01-10', '2027-01-03', '2026-12-27']) expect(kept.has(id)).toBe(true)
    expect(kept.has('2026-12-26')).toBe(false)

    // Months: Jan 2027 (newest Jan 15) down to Feb 2026 (newest Feb 28).
    expect(kept.has('2026-12-31')).toBe(true)
    expect(kept.has('2026-02-28')).toBe(true)
    expect(kept.has('2026-01-31')).toBe(false)
    expect(kept.has('2026-02-27')).toBe(false)

    // 7 dailies + 3 extra weeklies + 11 extra monthlies (some months coincide with weeks).
    expect(kept.size).toBeGreaterThan(18)
    expect(kept.size).toBeLessThanOrEqual(7 + 4 + 12)
  })

  it('keeps only the newest of several runs on one day', () => {
    const kept = selectRetained([at('2027-01-15T01:00:00Z', 'early'), at('2027-01-15T20:00:00Z', 'late'), at('2027-01-14T10:00:00Z', 'yesterday')])
    expect([...kept].sort()).toEqual(['late', 'yesterday'])
  })

  it('handles no runs and a short history', () => {
    expect(selectRetained([]).size).toBe(0)
    expect(selectRetained([at('2027-01-15T01:00:00Z', 'only')])).toEqual(new Set(['only']))
  })

  it('respects a custom policy', () => {
    const runs = Array.from({ length: 10 }, (_, i) => at(new Date(Date.UTC(2027, 0, 15) - i * 86_400_000).toISOString()))
    expect(selectRetained(runs, { daily: 2, monthly: 0, weekly: 0 }).size).toBe(2)
  })
})
