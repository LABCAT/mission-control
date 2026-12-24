import type { CollectionConfig, Field } from 'payload'

import { alertSubscriptionReadAccess } from './subscriptions'

/**
 * Alert run log (PJ-48): one record per digest run per tenant that had alerts to send. It says
 * when the run happened and how many alerts and emails it handled, so a site manager can see the
 * digest is running. No addresses are stored; per-email detail comes from the email log.
 *
 * Read only for everyone: the digest task writes with `overrideAccess: true`.
 */

export const ALERT_RUNS_SLUG = 'alert-runs'

/** Import-map path of the missed-run warning shown above the log (S-090). */
export const ALERT_RUNS_NOTICE_COMPONENT_PATH = '@mission-control/payload-jobs-alerts/rsc#AlertRunsNotice'

export const alertRunFields = (): Field[] => [
  { name: 'startedAt', type: 'date', required: true, index: true, admin: { readOnly: true } },
  { name: 'finishedAt', type: 'date', admin: { readOnly: true } },
  { name: 'alertsChecked', type: 'number', defaultValue: 0, admin: { description: 'Alerts that were due.' } },
  { name: 'emailsSent', type: 'number', defaultValue: 0 },
  { name: 'emailsFailed', type: 'number', defaultValue: 0 },
]

/**
 * In multi-tenant mode the multi-tenant plugin adds the `tenant` field, as it does for the
 * subscriptions, so the host lists this slug in its plugin's `collections`.
 */
export const alertRunCollection = ({
  slug = ALERT_RUNS_SLUG,
  tenantScoped = true,
}: { slug?: string; tenantScoped?: boolean } = {}): CollectionConfig => ({
  slug,
  access: {
    create: () => false,
    delete: () => false,
    read: alertSubscriptionReadAccess(tenantScoped),
    update: () => false,
  },
  admin: {
    defaultColumns: ['startedAt', 'alertsChecked', 'emailsSent', 'emailsFailed', 'finishedAt'],
    description: 'One record per alert digest run, newest first. Read only.',
    group: 'Job board',
    useAsTitle: 'startedAt',
  },
  defaultSort: '-startedAt',
  fields: alertRunFields(),
  versions: false,
})

/** A digest with daily alerts that has not run for this many days is flagged as missed. */
export const MISSED_RUN_DAYS = 2
/** A weekly-only digest runs on Mondays, so it is only missed after a week and a day. */
export const MISSED_WEEKLY_RUN_DAYS = 8

/**
 * A tenant has missed its digest when it has alerts and the log shows no run for longer than
 * its most frequent alert allows (`frequency`: daily 2 days, weekly-only 8 days), or none at
 * all once the oldest alert is that old. Shown to site managers.
 */
export const isRunMissed = ({
  frequency = 'daily',
  lastRunAt,
  now,
  oldestAlertAt,
}: {
  frequency?: 'daily' | 'weekly'
  lastRunAt: null | string | undefined
  now: Date
  oldestAlertAt: null | string | undefined
}): boolean => {
  const days = frequency === 'weekly' ? MISSED_WEEKLY_RUN_DAYS : MISSED_RUN_DAYS
  const since = lastRunAt ?? oldestAlertAt
  if (!since) return false

  return now.getTime() - new Date(since).getTime() > days * 24 * 60 * 60 * 1000
}
