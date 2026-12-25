'use client'

import { useEffect, useState } from 'react'

import { jobFromPath } from './ApproveJobButton'

type Membership = { role?: string; tenant?: { id: number | string } | number | string }
type Me = { id?: number | string; role?: string; tenants?: Membership[] | null }
type Job = {
  order?: unknown
  organisation?: unknown
  status?: string
  tenant?: { id: number | string } | number | string | null
}
type Plan = { id: number | string; name?: string; price?: number }

const idOf = (value: unknown): null | string => {
  if (typeof value === 'number' || typeof value === 'string') return String(value)
  if (value && typeof value === 'object' && 'id' in value) return idOf((value as { id: unknown }).id)
  return null
}

/**
 * Whether to offer "Invoice organisation" on a job: it is a draft or pending, nothing has been
 * ordered for it yet, and the user is a super admin or a site manager (`tenant-admin`) of the
 * job's tenant. Money is the site manager's alone, so an editor does not see it. The server
 * enforces this again; this hides a button it would refuse.
 */
export const canShowInvoice = (me: Me | null | undefined, job: Job | null | undefined): boolean => {
  if (!me || !job || (job.status !== 'draft' && job.status !== 'pending')) return false
  if (idOf(job.order) !== null || idOf(job.organisation) === null) return false
  if (me.role === 'super-admin') return true

  const tenant = idOf(job.tenant)
  if (tenant === null) return false

  return (me.tenants ?? []).some(
    (membership) => membership.role === 'tenant-admin' && idOf(membership.tenant) === tenant,
  )
}

/**
 * "Invoice organisation" on the admin job screen (S-046). A site manager who posted a job for an
 * organisation picks a plan, and this raises the order and its invoice through
 * `POST /api/<jobs>/:id/invoice`: the same checkout an employer's own job goes through.
 */
export const InvoiceJobButton = () => {
  const [target, setTarget] = useState<null | { id: string; slug: string; tenant: string }>(null)
  const [plans, setPlans] = useState<Plan[]>([])
  const [planId, setPlanId] = useState('')
  const [closeDate, setCloseDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<null | string>(null)

  useEffect(() => {
    const found = jobFromPath(window.location.pathname)
    if (!found) return

    const load = async () => {
      const me = (await (await fetch('/api/users/me', { credentials: 'same-origin' })).json()) as { user?: Me }
      const response = await fetch(`/api/${encodeURIComponent(found.slug)}/${encodeURIComponent(found.id)}?depth=0`, {
        credentials: 'same-origin',
      })
      if (!response.ok) return

      const job = (await response.json()) as Job
      if (!canShowInvoice(me.user, job)) return

      const tenant = idOf(job.tenant)
      const query = new URLSearchParams({ depth: '0', limit: '100', 'where[status][not_equals]': 'archived' })
      if (tenant !== null) query.set('where[tenant][equals]', tenant)
      const planResponse = await fetch(`/api/plans?${query.toString()}`, { credentials: 'same-origin' })
      if (!planResponse.ok) return

      setPlans(((await planResponse.json()) as { docs?: Plan[] }).docs ?? [])
      setTarget({ ...found, tenant: tenant ?? '' })
    }

    load().catch(() => {})
  }, [])

  if (!target) return null

  const invoice = async () => {
    if (!planId) {
      setError('Pick the plan to bill.')

      return
    }
    setBusy(true)
    setError(null)

    try {
      const response = await fetch(`/api/${encodeURIComponent(target.slug)}/${encodeURIComponent(target.id)}/invoice`, {
        body: JSON.stringify({ closeDate: closeDate || null, planId }),
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } }
        setError(body.error?.message ?? 'Could not invoice this job.')

        return
      }

      window.location.reload()
    } catch {
      setError('Could not invoice this job.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
        Plan to invoice
        <select onChange={(event) => setPlanId(event.target.value)} value={planId}>
          <option value="">Pick a plan</option>
          {plans.map((plan) => (
            <option key={String(plan.id)} value={String(plan.id)}>
              {plan.name ?? `Plan ${String(plan.id)}`}
            </option>
          ))}
        </select>
      </label>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
        Close date (optional)
        <input onChange={(event) => setCloseDate(event.target.value)} type="date" value={closeDate} />
      </label>
      <button
        className="btn btn--style-secondary btn--size-medium"
        disabled={busy}
        onClick={() => void invoice()}
        style={{ cursor: 'pointer' }}
        title="Raises the order for this job's organisation and invoices it. Priced from the plan, never typed in."
        type="button"
      >
        Invoice organisation
      </button>
      {error ? (
        <span role="alert" style={{ color: 'var(--theme-error-500)' }}>
          {error}
        </span>
      ) : null}
    </div>
  )
}
