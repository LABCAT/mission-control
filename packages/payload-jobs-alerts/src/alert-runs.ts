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
    defaultColumns: ['startedAt', 'alertsChecked', 'emailsSent', 'emailsFailed'],
    description: 'One record per alert digest run. Read only.',
    group: 'Job board',
    useAsTitle: 'startedAt',
  },
  fields: alertRunFields(),
  versions: false,
})

/** A digest that has not run for this many days is flagged as missed. */
export const MISSED_RUN_DAYS = 2

/**
 * A tenant has missed its digest when it has alerts waiting and the log shows no run for more
 * than two days (or none at all, once the alerts are older than that). Shown to site managers.
 */
export const isRunMissed = ({
  lastRunAt,
  now,
  oldestAlertAt,
}: {
  lastRunAt: null | string | undefined
  now: Date
  oldestAlertAt: null | string | undefined
}): boolean => {
  const limit = MISSED_RUN_DAYS * 24 * 60 * 60 * 1000
  const since = lastRunAt ?? oldestAlertAt
  if (!since) return false

  return now.getTime() - new Date(since).getTime() > limit
}
