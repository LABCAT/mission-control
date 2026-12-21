import type { CollectionConfig, Field } from 'payload'

/**
 * Alert run log (PJ-48): one record per run per tenant.
 * Track when a daily/weekly digest started/finished,
 * how many alerts were checked, and how many emails were sent/failed.
 * No PII is stored; per-email detail comes from the email log.
 */

export const ALERT_RUNS_SLUG = 'alert-runs'

/** Frequencies an alert run can be scheduled for. */
export const ALERT_RUN_FREQUENCIES = ['daily', 'weekly'] as const
export type AlertRunFrequency = (typeof ALERT_RUN_FREQUENCIES)[number]

/** The schedule interval for a run (seconds-based cron, 6 fields). */
export type AlertRunSchedule = {
  cron: string // e.g. "0 9 * * *" for 9am daily
}

/** Raw data for one alert run record. */
export type AlertRunDoc = {
  /** When the run started (UTC). */
  startedAt: string
  /** When the run finished (UTC), or null if still running. */
  finishedAt?: string
  /** How many alerts were checked during this run. */
  alertsChecked: number
  /** How many alert emails were successfully sent. */
  emailsSent: number
  /** How many alert emails failed to send. */
  emailsFailed: number
  /** The tenant this run belongs to. */
  tenant: number | string
  /** The frequency this run is scheduled for. */
  frequency: AlertRunFrequency
  /** The cron schedule for when this run should execute. */
  schedule: AlertRunSchedule
}

/** Field definitions for the alert-runs collection. */
export const alertRunsFields = (): Field[] => [
  {
    name: 'startedAt',
    type: 'date',
    required: true,
    admin: {
      description: 'When the daily/weekly digest run started (UTC).',
      readOnly: true,
    },
  },
  {
    name: 'finishedAt',
    type: 'date',
    admin: {
      description: 'When the run finished (UTC). Null if still running.',
    },
  },
  {
    name: 'alertsChecked',
    type: 'number',
    defaultValue: 0,
    admin: {
      description: 'How many alerts were checked during this run.',
    },
  },
  {
    name: 'emailsSent',
    type: 'number',
    defaultValue: 0,
    admin: {
      description: 'How many alert emails were successfully sent.',
    },
  },
  {
    name: 'emailsFailed',
    type: 'number',
    defaultValue: 0,
    admin: {
      description: 'How many alert emails failed to send.',
    },
  },
  {
    name: 'tenant',
    type: 'relationship',
    relationTo: 'tenants',
    required: true,
    admin: {
      description: 'The tenant this run belongs to.',
    },
  },
  {
    name: 'frequency',
    type: 'select',
    defaultValue: 'daily',
    options: [
      { label: 'Daily', value: 'daily' },
      { label: 'Weekly', value: 'weekly' },
    ],
    admin: {
      description: 'How often the digest goes out. Daily is the legacy behaviour.',
    },
  },
  {
    name: 'schedule',
    type: 'group',
    fields: [
      {
        name: 'cron',
        type: 'text',
        defaultValue: '0 9 * * *',
        admin: {
          description:
            'Cron schedule (6 fields, seconds first) for when this run should execute. e.g. "0 9 * * *" for 9am daily.',
          step: 1,
        },
      },
    ],
    admin: {
      description: 'The cron schedule for when this digest run should execute.',
    },
  },
]

/**
 * Collection config for the alert-runs collection.
 * In single-tenant mode the `tenant` field is optional (falls back to the single tenant).
 */
export const alertRunCollection = (): CollectionConfig => ({
  slug: ALERT_RUNS_SLUG,
  admin: {
    defaultColumns: ['tenant', 'startedAt', 'frequency', 'emailsSent', 'emailsFailed'],
    description: 'Alert digest run log. One record per run per tenant.',
    useAsTitle: 'tenant',
    group: 'Job board',
  },
  fields: alertRunsFields(),
  hooks: {
    beforeChange: [
      async ({ data, originalDoc, req }) => {
        // Set tenant from context if multi-tenant
        if (req?.payload && req?.payload?.config && req.payload.config.multitenancy === true) {
          // Tenant will be set by the task handler
        }
        return data
      },
    ],
  },
  versions: false,
})