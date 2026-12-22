import { describe, expect, it } from 'vitest'

import { isRunMissed } from './alert-runs'
import { isDigestDue, localClock, matchingJobsWhere } from './digest'

// Pacific/Efate is UTC+11 all year. 2026-12-21 is a Monday.
const EFATE = 'Pacific/Efate'

describe('digest timing @S-088', () => {
  it('reads the tenant’s local clock, not UTC', () => {
    // 21:30 UTC on Sunday the 20th is 08:30 on Monday the 21st in Efate.
    expect(localClock(new Date('2026-12-20T21:30:00Z'), EFATE)).toEqual({ date: '2026-12-21', hour: 8, weekday: 1 })
  })

  it('waits for the local run hour', () => {
    const due = (iso: string) => isDigestDue({ frequency: 'daily', now: new Date(iso), timeZone: EFATE })
    expect(due('2026-12-20T21:59:00Z')).toBe(false) // 08:59 local
    expect(due('2026-12-20T22:00:00Z')).toBe(true) // 09:00 local
    expect(due('2026-12-21T05:00:00Z')).toBe(true) // 16:00 local: a late run still sends
  })

  it('sends a daily alert once per local day', () => {
    const now = new Date('2026-12-20T23:00:00Z') // 10:00 on the 21st
    expect(isDigestDue({ frequency: 'daily', lastSentAt: '2026-12-20T22:05:00Z', now, timeZone: EFATE })).toBe(false)
    expect(isDigestDue({ frequency: 'daily', lastSentAt: '2026-12-19T22:05:00Z', now, timeZone: EFATE })).toBe(true)
  })

  it('sends a weekly alert on Mondays only', () => {
    const monday = new Date('2026-12-20T23:00:00Z')
    const tuesday = new Date('2026-12-21T23:00:00Z')
    expect(isDigestDue({ frequency: 'weekly', now: monday, timeZone: EFATE })).toBe(true)
    expect(isDigestDue({ frequency: 'weekly', now: tuesday, timeZone: EFATE })).toBe(false)
  })

  it('treats an unknown timezone as UTC', () => {
    const now = new Date('2026-12-21T09:00:00Z')
    expect(isDigestDue({ frequency: 'daily', now, timeZone: 'Not/AZone' })).toBe(true)
  })
})

describe('digest matching @S-088', () => {
  const now = new Date('2026-12-21T00:00:00Z')

  it('always limits to live jobs after the window, in the tenant', () => {
    const where = matchingJobsWhere({}, { now, since: '2026-12-20T00:00:00Z', tenantID: 7 })
    const text = JSON.stringify(where)
    expect(text).toContain('"status":{"equals":"published"}')
    expect(text).toContain('"publishedAt":{"greater_than":"2026-12-20T00:00:00Z"}')
    expect(text).toContain('"tenant":{"equals":7}')
  })

  it('adds only the filters the alert has, accepting ids or populated docs', () => {
    const where = matchingJobsWhere(
      { categories: [{ id: 3 }], keywords: 'nurse', locations: [5, 6], types: [] },
      { now, since: 'x', tenantID: 1 },
    )
    const text = JSON.stringify(where)
    expect(text).toContain('"categories":{"in":[3]}')
    expect(text).toContain('"location":{"in":[5,6]}')
    expect(text).toContain('"companyName":{"like":"nurse"}')
    expect(text).toContain('"title":{"like":"nurse"}')
    expect(text).not.toContain('jobType')
  })
})

describe('missed runs @S-088', () => {
  const now = new Date('2026-12-21T09:00:00Z')

  it('flags a digest that has not run for more than two days', () => {
    expect(isRunMissed({ lastRunAt: '2026-12-18T09:00:00Z', now, oldestAlertAt: '2026-01-01T00:00:00Z' })).toBe(true)
    expect(isRunMissed({ lastRunAt: '2026-12-20T09:00:00Z', now, oldestAlertAt: '2026-01-01T00:00:00Z' })).toBe(false)
  })

  it('gives weekly-only tenants a week and a day, so Thursday after a Monday run is not missed', () => {
    const thursday = new Date('2026-12-24T09:00:00Z')
    const monday = '2026-12-21T09:00:00Z'
    expect(isRunMissed({ frequency: 'daily', lastRunAt: monday, now: thursday, oldestAlertAt: null })).toBe(true)
    expect(isRunMissed({ frequency: 'weekly', lastRunAt: monday, now: thursday, oldestAlertAt: null })).toBe(false)
    expect(isRunMissed({ frequency: 'weekly', lastRunAt: monday, now: new Date('2026-12-30T09:00:00Z'), oldestAlertAt: null })).toBe(true)
  })

  it('flags alerts that have waited with no run at all, but not a brand new one', () => {
    expect(isRunMissed({ lastRunAt: null, now, oldestAlertAt: '2026-12-10T00:00:00Z' })).toBe(true)
    expect(isRunMissed({ lastRunAt: null, now, oldestAlertAt: '2026-12-21T00:00:00Z' })).toBe(false)
    expect(isRunMissed({ lastRunAt: null, now, oldestAlertAt: null })).toBe(false)
  })
})
