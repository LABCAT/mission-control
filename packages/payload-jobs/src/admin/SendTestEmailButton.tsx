'use client'

import { useState } from 'react'

import { jobFromPath } from './ApproveJobButton'

/** What the test endpoint answered, as one sentence for the site manager. */
export const testResultMessage = (body: { error?: { message?: string } | string; redirected?: boolean; status?: string }): string => {
  if (body.status === 'sent') {
    return body.redirected ? 'Test sent to the test inbox (this is not production).' : 'Test sent to your address.'
  }
  if (body.status === 'skipped') return 'Nothing was sent: your address is suppressed or the site has no test inbox.'

  const reason = typeof body.error === 'string' ? body.error : body.error?.message

  return reason ? `The test could not be sent: ${reason}` : 'The test could not be sent.'
}

/**
 * "Send a test" on the email template screen (S-107). Sends the saved template to the signed-in
 * user's own address with each variable shown by its name, so the site manager sees the layout,
 * the logo, the colours and the footer around the text. Save first: it sends what is stored.
 */
export const SendTestEmailButton = () => {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<null | string>(null)
  const target = typeof window === 'undefined' ? null : jobFromPath(window.location.pathname)
  if (!target) return null

  const send = async () => {
    setBusy(true)
    setMessage(null)

    try {
      const response = await fetch(`/api/${encodeURIComponent(target.slug)}/${encodeURIComponent(target.id)}/test`, {
        credentials: 'same-origin',
        method: 'POST',
      })
      setMessage(testResultMessage((await response.json().catch(() => ({}))) as never))
    } catch {
      setMessage('The test could not be sent.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
      <button
        className="btn btn--style-secondary btn--size-medium"
        disabled={busy}
        onClick={() => void send()}
        style={{ cursor: 'pointer' }}
        title="Sends the saved email to your own address. Save your changes first."
        type="button"
      >
        Send a test to me
      </button>
      {message ? <span role="status">{message}</span> : null}
    </div>
  )
}
