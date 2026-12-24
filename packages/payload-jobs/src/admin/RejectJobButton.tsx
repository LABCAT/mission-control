'use client'

import { useEffect, useState } from 'react'

import { canShowApprove, jobFromPath } from './ApproveJobButton'

type Me = Parameters<typeof canShowApprove>[0]
type Job = Parameters<typeof canShowApprove>[1]

/**
 * "Reject" beside Approve on the admin job screen (S-116). A reason is required: the employer
 * reads it on their dashboard. Same visibility as Approve (a pending job, a site manager of its
 * tenant); `POST /api/<jobs>/:id/reject` checks again.
 */
export const RejectJobButton = () => {
  const [target, setTarget] = useState<null | { id: string; slug: string }>(null)
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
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

      if (canShowApprove(me.user, (await response.json()) as Job)) setTarget(found)
    }

    load().catch(() => {})
  }, [])

  if (!target) return null

  const reject = async () => {
    if (!reason.trim()) {
      setError('Give the employer a reason.')

      return
    }
    setBusy(true)
    setError(null)

    try {
      const response = await fetch(`/api/${encodeURIComponent(target.slug)}/${encodeURIComponent(target.id)}/reject`, {
        body: JSON.stringify({ reason }),
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } }
        setError(body.error?.message ?? 'Could not reject this job.')

        return
      }

      window.location.reload()
    } catch {
      setError('Could not reject this job.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
      {open ? (
        <>
          <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
            Reason shown to the employer
            <textarea maxLength={1000} onChange={(event) => setReason(event.target.value)} required rows={3} value={reason} />
          </label>
          <button
            className="btn btn--style-secondary btn--size-medium"
            disabled={busy}
            onClick={() => void reject()}
            style={{ cursor: 'pointer' }}
            type="button"
          >
            Reject job
          </button>
          <button
            className="btn btn--style-secondary btn--size-medium"
            disabled={busy}
            onClick={() => setOpen(false)}
            style={{ cursor: 'pointer' }}
            type="button"
          >
            Cancel
          </button>
        </>
      ) : (
        <button
          className="btn btn--style-secondary btn--size-medium"
          onClick={() => setOpen(true)}
          style={{ cursor: 'pointer' }}
          title="Sends this job back to its employer as a draft, with your reason."
          type="button"
        >
          Reject
        </button>
      )}
      {error ? (
        <span role="alert" style={{ color: 'var(--theme-error-500)' }}>
          {error}
        </span>
      ) : null}
    </div>
  )
}
