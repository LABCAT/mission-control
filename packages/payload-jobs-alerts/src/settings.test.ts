import { describe, expect, it } from 'vitest'

import {
  alertSettings,
  alertSettingsFields,
  DEFAULT_DIGEST_HOUR,
  DEFAULT_DIGEST_MAX_JOBS,
  MAX_DIGEST_MAX_JOBS,
} from './settings'

describe('alert digest tenant settings @S-089', () => {
  it('keeps today’s values (20 jobs, from 09:00) for a tenant that set nothing', () => {
    for (const source of [null, undefined, {}, { alertsDigestHour: null, alertsDigestMaxJobs: null }]) {
      expect(alertSettings(source)).toMatchObject({ digestHour: 9, digestMaxJobs: 20 })
    }
    expect([DEFAULT_DIGEST_HOUR, DEFAULT_DIGEST_MAX_JOBS]).toEqual([9, 20])
  })

  it('reads the tenant’s cap and hour, midnight included', () => {
    expect(alertSettings({ alertsDigestHour: 0, alertsDigestMaxJobs: 5 })).toMatchObject({ digestHour: 0, digestMaxJobs: 5 })
    expect(alertSettings({ alertsDigestHour: 23 }).digestHour).toBe(23)
  })

  it('never lets a bad value switch the digest off or flood an email', () => {
    expect(alertSettings({ alertsDigestHour: 24 }).digestHour).toBe(9)
    expect(alertSettings({ alertsDigestHour: -1 }).digestHour).toBe(9)
    expect(alertSettings({ alertsDigestHour: 9.5 }).digestHour).toBe(9)
    expect(alertSettings({ alertsDigestMaxJobs: 0 }).digestMaxJobs).toBe(20)
    expect(alertSettings({ alertsDigestMaxJobs: 500 }).digestMaxJobs).toBe(MAX_DIGEST_MAX_JOBS)
  })

  it('has number fields with the same defaults and bounds', () => {
    const fields = alertSettingsFields() as { defaultValue?: number; max?: number; min?: number; name: string; validate: (value: number) => true | string }[]
    const hour = fields.find((field) => field.name === 'alertsDigestHour')
    const jobs = fields.find((field) => field.name === 'alertsDigestMaxJobs')

    expect([hour?.defaultValue, hour?.min, hour?.max]).toEqual([9, 0, 23])
    expect([jobs?.defaultValue, jobs?.min, jobs?.max]).toEqual([20, 1, 50])
    expect(hour?.validate(24)).toMatch(/0 to 23/)
    expect(hour?.validate(0)).toBe(true)
    expect(jobs?.validate(51)).toMatch(/1 to 50/)
  })
})
