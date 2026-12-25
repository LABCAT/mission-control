import type { CollectionSlug, Payload, Where } from 'payload'

import { getUserTenantIDsByRole, isAddOnEnabled, isSuperAdmin, type MissionControlUser } from '@mission-control/payload-jobs'

import { ALERT_RUNS_SLUG, isRunMissed } from './alert-runs'
import { ALERTS_ADD_ON_KEY } from './service'
import { ALERT_READER_ROLES, ALERT_SUBSCRIPTIONS_SLUG } from './subscriptions'

/**
 * Is a tenant's alert digest running? (S-090) What the admin shows above the run log: the last
 * recorded run and, using the same `isRunMissed` rule the digest task reports, whether a run was
 * missed. A tenant with no alerts, or with the add-on off, is never flagged.
 */

export type AlertRunStatus = {
  lastRunAt: null | string
  missed: boolean
  tenantID: number | string
  tenantName: string
}

export type AlertRunStatusOptions = {
  alertsSlug?: string
  now?: Date
  runsSlug?: string
  tenantsSlug?: string
  /** Whose view it is: a super admin sees every tenant, a site manager their own. No user, no rows. */
  user?: unknown
}

/** One tenant: its newest run, its oldest live alert and whether it has a daily one. */
export const tenantRunStatus = async (
  payload: Payload,
  tenant: { id: number | string; name?: unknown },
  { alertsSlug = ALERT_SUBSCRIPTIONS_SLUG, now = new Date(), runsSlug = ALERT_RUNS_SLUG }: AlertRunStatusOptions = {},
): Promise<AlertRunStatus> => {
  const scope: Where = { tenant: { equals: tenant.id } }
  const live: Where = { and: [scope, { confirmed: { equals: true } }, { active: { not_equals: false } }] }

  const [oldest, daily, lastRun] = await Promise.all([
    payload.find({
      collection: alertsSlug as CollectionSlug,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      sort: 'createdAt',
      where: live,
    }),
    payload.find({
      collection: alertsSlug as CollectionSlug,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      where: { and: [live, { frequency: { not_equals: 'weekly' } }] },
    }),
    payload.find({
      collection: runsSlug as CollectionSlug,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      sort: '-startedAt',
      where: scope,
    }),
  ])
  const lastRunAt = (lastRun.docs[0] as undefined | { startedAt?: string })?.startedAt ?? null

  return {
    lastRunAt,
    missed: isRunMissed({
      frequency: daily.totalDocs > 0 ? 'daily' : 'weekly',
      lastRunAt,
      now,
      oldestAlertAt: (oldest.docs[0] as undefined | { createdAt?: string })?.createdAt,
    }),
    tenantID: tenant.id,
    tenantName: String(tenant.name ?? tenant.id),
  }
}

/**
 * The tenants the user may read that have the alerts add-on on, each with its run status. The
 * tenants come back through the user's own access, so a site manager sees their site only.
 */
export const alertRunStatuses = async (
  payload: Payload,
  { tenantsSlug = 'tenants', user, ...options }: AlertRunStatusOptions,
): Promise<AlertRunStatus[]> => {
  if (!user) return []

  // The same readers as the run log itself: a super admin sees every site, a site manager theirs.
  const member = user as MissionControlUser
  const tenantIDs = isSuperAdmin(member) ? null : getUserTenantIDsByRole(member, ALERT_READER_ROLES)
  if (tenantIDs?.length === 0) return []

  const tenants = await payload.find({
    collection: tenantsSlug as CollectionSlug,
    depth: 0,
    limit: 100,
    overrideAccess: true,
    ...(tenantIDs ? { where: { id: { in: tenantIDs } } } : {}),
  })

  return Promise.all(
    tenants.docs
      .filter((tenant) => isAddOnEnabled(tenant as { addOns?: unknown }, ALERTS_ADD_ON_KEY))
      .map((tenant) => tenantRunStatus(payload, tenant as never, options)),
  )
}
