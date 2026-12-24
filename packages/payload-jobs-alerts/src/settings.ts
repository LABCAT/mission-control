import type { Field } from 'payload'

/**
 * Per-tenant alert settings (PJ-47). The add-on appends these fields to the tenants collection
 * (or the settings global on a single-tenant site); every default is vwok's behaviour.
 */

export const ALERTS_ALLOW_WITHOUT_ACCOUNT_FIELD = 'alertsAllowWithoutAccount'
export const ALERTS_DOUBLE_OPT_IN_FIELD = 'alertsDoubleOptIn'
export const ALERTS_MAX_PER_EMAIL_FIELD = 'alertsMaxPerEmail'

export const ALERTS_DIGEST_MAX_JOBS_FIELD = 'alertsDigestMaxJobs'
export const ALERTS_DIGEST_HOUR_FIELD = 'alertsDigestHour'

export const DEFAULT_ALERTS_MAX_PER_EMAIL = 10
export const MAX_ALERTS_MAX_PER_EMAIL = 50
/** Jobs one digest email lists (S-089). The default is the old site's cap. */
export const DEFAULT_DIGEST_MAX_JOBS = 20
export const MAX_DIGEST_MAX_JOBS = 50
/** The tenant-local hour digests go out from (S-089). The task is hourly, so any hour works. */
export const DEFAULT_DIGEST_HOUR = 9

export type AlertSettings = {
  /** Visitors may subscribe with just an email address. Off means they must be signed in. */
  allowWithoutAccount: boolean
  /** A new alert waits for the emailed confirmation link. Off activates it at once. */
  doubleOptIn: boolean
  /** How many alerts one address can hold on this site. */
  maxPerEmail: number
  /** The most jobs one digest email lists. */
  digestMaxJobs: number
  /** Tenant-local hour (0-23) from which the day's digest may send. */
  digestHour: number
}

/** A tenant (or settings global) as far as the alerts are concerned. */
export type AlertSettingsSource = Record<string, unknown> | null | undefined

/** Anything unset or unusable falls back to the default, never to "off". */
export const alertSettings = (source: AlertSettingsSource): AlertSettings => {
  const max = source?.[ALERTS_MAX_PER_EMAIL_FIELD]
  const jobs = source?.[ALERTS_DIGEST_MAX_JOBS_FIELD]
  const hour = source?.[ALERTS_DIGEST_HOUR_FIELD]

  return {
    digestHour:
      typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_DIGEST_HOUR,
    digestMaxJobs:
      typeof jobs === 'number' && Number.isInteger(jobs) && jobs >= 1
        ? Math.min(jobs, MAX_DIGEST_MAX_JOBS)
        : DEFAULT_DIGEST_MAX_JOBS,
    allowWithoutAccount: source?.[ALERTS_ALLOW_WITHOUT_ACCOUNT_FIELD] !== false,
    doubleOptIn: source?.[ALERTS_DOUBLE_OPT_IN_FIELD] !== false,
    maxPerEmail:
      typeof max === 'number' && Number.isInteger(max) && max >= 1
        ? Math.min(max, MAX_ALERTS_MAX_PER_EMAIL)
        : DEFAULT_ALERTS_MAX_PER_EMAIL,
  }
}

export const alertSettingsFields = (): Field[] => [
  {
    name: ALERTS_ALLOW_WITHOUT_ACCOUNT_FIELD,
    type: 'checkbox',
    defaultValue: true,
    admin: {
      description:
        'Let visitors set up job alerts with just an email address. Turn off to require a signed-in account.',
    },
  },
  {
    name: ALERTS_DOUBLE_OPT_IN_FIELD,
    type: 'checkbox',
    defaultValue: true,
    admin: {
      description:
        'New alerts wait until the subscriber follows the link in a confirmation email. Turn off to start them at once.',
    },
  },
  {
    name: ALERTS_MAX_PER_EMAIL_FIELD,
    type: 'number',
    defaultValue: DEFAULT_ALERTS_MAX_PER_EMAIL,
    min: 1,
    max: MAX_ALERTS_MAX_PER_EMAIL,
    admin: { description: 'How many job alerts one email address can have on this site.', step: 1 },
    validate: (value: null | number | undefined) => {
      if (value === null || value === undefined) return true
      return Number.isInteger(value) && value >= 1 && value <= MAX_ALERTS_MAX_PER_EMAIL
        ? true
        : `Use a whole number from 1 to ${MAX_ALERTS_MAX_PER_EMAIL}`
    },
  },
  {
    name: ALERTS_DIGEST_MAX_JOBS_FIELD,
    type: 'number',
    defaultValue: DEFAULT_DIGEST_MAX_JOBS,
    min: 1,
    max: MAX_DIGEST_MAX_JOBS,
    admin: { description: 'The most jobs one alert email lists. Newer jobs come first.', step: 1 },
    validate: (value: null | number | undefined) => {
      if (value === null || value === undefined) return true
      return Number.isInteger(value) && value >= 1 && value <= MAX_DIGEST_MAX_JOBS
        ? true
        : `Use a whole number from 1 to ${MAX_DIGEST_MAX_JOBS}`
    },
  },
  {
    name: ALERTS_DIGEST_HOUR_FIELD,
    type: 'number',
    defaultValue: DEFAULT_DIGEST_HOUR,
    min: 0,
    max: 23,
    admin: {
      description:
        'The hour of the day (0-23, in the site’s timezone) from which alert emails go out. The digest checks hourly, so a later hour is picked up the same day.',
      step: 1,
    },
    validate: (value: null | number | undefined) => {
      if (value === null || value === undefined) return true
      return Number.isInteger(value) && value >= 0 && value <= 23 ? true : 'Use a whole hour from 0 to 23'
    },
  },
]
