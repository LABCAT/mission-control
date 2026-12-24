import type { ServerProps } from 'payload'

import { alertRunStatuses } from '../run-status'

/**
 * The missed-run warning above the alert run log (S-090). Server component: it reads the tenants
 * the signed-in user can see and shows a notice for each whose digest has not run when it should.
 * Plain elements, like the site manager dashboard: this is Payload admin chrome.
 */
export const AlertRunsNotice = async ({
  alertsSlug,
  payload,
  runsSlug,
  tenantsSlug,
  user,
}: ServerProps & { alertsSlug?: string; runsSlug?: string; tenantsSlug?: string }) => {
  const statuses = await alertRunStatuses(payload, { alertsSlug, runsSlug, tenantsSlug, user })
  const missed = statuses.filter((status) => status.missed)
  if (missed.length === 0) return null

  return (
    <div
      role="alert"
      style={{
        background: 'var(--theme-warning-100, #fff4d6)',
        border: '1px solid var(--theme-warning-500, #d99a00)',
        borderRadius: '4px',
        color: 'var(--theme-warning-900, #5c3d00)',
        margin: '0 0 1rem',
        padding: '0.75rem 1rem',
      }}
    >
      <strong>Alert emails have not gone out when they should.</strong>
      <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.25rem' }}>
        {missed.map((status) => (
          <li key={status.tenantID}>
            {status.tenantName}:{' '}
            {status.lastRunAt ? `last run ${status.lastRunAt.slice(0, 16).replace('T', ' ')} UTC` : 'no run recorded yet'}
          </li>
        ))}
      </ul>
    </div>
  )
}
