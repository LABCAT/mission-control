'use client'

import { useCallback, useEffect, useState } from 'react'

type Run = {
  dbBytes: number
  dbDocs: number
  error: null | string
  filesBytes: number
  filesChecked: number
  filesCopied: number
  filesFailed: number
  finishedAt: null | string
  phase: null | string
  purged: boolean
  runId: string
  startedAt: string
  status: 'failed' | 'partial' | 'running' | 'succeeded'
  trigger: string
}

type Status = {
  configured: boolean
  destination: null | { bucket: string; endpoint: string; prefix: string }
  filesSynced: boolean
  hourUtc: number
  missing: string[]
  retention: { daily: number; monthly: number; weekly: number }
  runs: Run[]
  stale: boolean
}

type Download = { expiresInSeconds: number; files: { name: string; url: string }[]; runId: string }

const size = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }

  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`
}
const when = (value: null | string) => (value ? new Date(value).toLocaleString() : '-')

/**
 * Backup status page (/admin/backups), super admins only: the last runs with sizes, time-limited
 * download links for a run's encrypted export, and "Back up now". All work is in `/api/backups`.
 */
export const BackupsView = () => {
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [download, setDownload] = useState<Download | null>(null)

  const load = useCallback(async () => {
    const response = await fetch('/api/backups/status', { credentials: 'include' })
    const body = (await response.json()) as Status & { error?: string }
    if (!response.ok) return setError(body.error ?? 'Could not load the backup status.')
    setError(undefined)
    setStatus(body)
  }, [])

  useEffect(() => {
    load().catch(() => setError('Could not load the backup status.'))
  }, [load])

  const backUpNow = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const response = await fetch('/api/backups/run', { credentials: 'include', method: 'POST' })
      const body = (await response.json()) as { error?: string; outcome?: { error?: string; state: string } }
      if (!response.ok) setError(body.error ?? 'Could not start the backup.')
      else if (body.outcome?.error) setError(body.outcome.error)
      await load()
    } catch {
      setError('Could not start the backup.')
    } finally {
      setBusy(false)
    }
  }

  const openDownload = async (runId: string) => {
    setError(undefined)
    const response = await fetch(`/api/backups/download?run=${encodeURIComponent(runId)}`, { credentials: 'include' })
    const body = (await response.json()) as Download & { error?: string }
    if (!response.ok) return setError(body.error ?? 'Could not prepare the download.')
    setDownload(body)
  }

  const running = status?.runs.some((run) => run.status === 'running') ?? false

  return (
    <div style={{ margin: '2rem auto', maxWidth: '60rem', padding: '0 1rem' }}>
      <h1>Backups</h1>
      {error ? <p role="alert">{error}</p> : null}
      {status === null && !error ? <p>Loading…</p> : null}
      {status && !status.configured ? (
        <p>
          Off-site backups are not set up. Missing settings: <code>{status.missing.join(', ')}</code>. See docs/BACKUPS.md for the steps.
        </p>
      ) : null}
      {status?.configured ? (
        <>
          <p>
            Daily after {String(status.hourUtc).padStart(2, '0')}:00 UTC to <code>{status.destination?.endpoint}/{status.destination?.bucket}/{status.destination?.prefix}</code>
            , encrypted before upload. Keeps {status.retention.daily} daily, {status.retention.weekly} weekly and {status.retention.monthly} monthly.
            {status.filesSynced ? ' Uploaded files are mirrored too.' : ' File sync is off here (no R2 bucket).'}
          </p>
          {status.stale ? <p role="alert">No successful backup in the last 36 hours.</p> : null}
          <p>
            <button disabled={busy} onClick={backUpNow} type="button">
              {busy ? 'Working…' : running ? 'Continue the running backup' : 'Back up now'}
            </button>
          </p>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                {['Started', 'Status', 'How', 'Finished', 'Database', 'Files copied', 'Download'].map((heading) => (
                  <th key={heading} style={{ padding: '0.25rem 0.5rem', textAlign: 'left' }}>
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {status.runs.map((run) => (
                <tr key={run.runId}>
                  <td style={{ padding: '0.25rem 0.5rem' }}>{when(run.startedAt)}</td>
                  <td style={{ padding: '0.25rem 0.5rem' }} title={run.error ?? undefined}>
                    {run.status}
                    {run.status === 'running' && run.phase ? ` (${run.phase})` : ''}
                    {run.error ? <div style={{ fontSize: '0.8em' }}>{run.error}</div> : null}
                  </td>
                  <td style={{ padding: '0.25rem 0.5rem' }}>{run.trigger}</td>
                  <td style={{ padding: '0.25rem 0.5rem' }}>{when(run.finishedAt)}</td>
                  <td style={{ padding: '0.25rem 0.5rem' }}>
                    {run.dbDocs} docs, {size(run.dbBytes)}
                  </td>
                  <td style={{ padding: '0.25rem 0.5rem' }}>
                    {run.filesCopied} of {run.filesChecked} checked, {size(run.filesBytes)}
                    {run.filesFailed > 0 ? `, ${run.filesFailed} failed` : ''}
                  </td>
                  <td style={{ padding: '0.25rem 0.5rem' }}>
                    {(run.status === 'succeeded' || run.status === 'partial') && !run.purged ? (
                      <button onClick={() => openDownload(run.runId)} type="button">
                        Download
                      </button>
                    ) : (
                      '-'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {status.runs.length === 0 ? <p>No backups yet. The first one starts after the hour above, or press Back up now.</p> : null}
        </>
      ) : null}
      {download ? (
        <section aria-label="Download links">
          <h2>Export {download.runId}</h2>
          <p>
            Encrypted files; you need BACKUP_ENCRYPTION_KEY to open them (docs/BACKUPS.md). Links stop working in {Math.round(download.expiresInSeconds / 60)} minutes.
          </p>
          <ul>
            {download.files.map((file) => (
              <li key={file.name}>
                <a href={file.url} rel="noreferrer">
                  {file.name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
