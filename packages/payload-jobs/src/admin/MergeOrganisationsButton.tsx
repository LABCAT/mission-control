'use client'

import { useEffect, useState } from 'react'

// Must match MERGE_CSRF_HEADER in ../merge-organisations.ts. Not imported: this file ships to the
// browser and must not pull the server module (and `payload`) in.
const CSRF_HEADER = 'x-mc-merge-organisations'

/**
 * The collection and document id from the admin URL, e.g. `/admin/collections/organisations/12`.
 * The collection slug is read from the URL because a host can rename it (PJ-80).
 */
export const organisationFromPath = (pathname: string): null | { id: string; slug: string } => {
  const match = /\/collections\/([^/]+)\/([^/?#]+)\/?$/.exec(pathname)
  if (!match?.[1] || !match[2] || match[2] === 'create') return null

  return { id: decodeURIComponent(match[2]), slug: decodeURIComponent(match[1]) }
}

type Organisation = { id: number | string; mergedInto?: unknown; name?: string; tenant?: unknown }

const idOf = (value: unknown): null | number | string => {
  if (value === null || value === undefined) return null

  return typeof value === 'object' ? ((value as { id?: number | string }).id ?? null) : (value as number | string)
}

/** Only an organisation that has not been merged away can be merged. */
export const canOfferMerge = (organisation: Organisation | null | undefined): boolean =>
  Boolean(organisation) && idOf(organisation?.mergedInto) === null

/**
 * "Merge into…" on an organisation's admin screen (PJ-29, S-064). A site manager picks the
 * organisation to keep. Jobs, members, orders and credits move to it and both flags clear. The
 * server checks the role, the tenant and the CSRF header again, so this only hides a button that
 * would be refused.
 */
export const MergeOrganisationsButton = () => {
  const [target, setTarget] = useState('')
  const [current, setCurrent] = useState<null | { id: string; slug: string }>(null)
  const [options, setOptions] = useState<Organisation[]>([])
  const [error, setError] = useState<null | string>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const found = organisationFromPath(window.location.pathname)
    if (!found) return

    const load = async () => {
      const own = await fetch(`/api/${encodeURIComponent(found.slug)}/${encodeURIComponent(found.id)}?depth=0`, {
        credentials: 'same-origin',
      })
      if (!own.ok) return

      const organisation = (await own.json()) as Organisation
      const tenant = idOf(organisation.tenant)
      if (!canOfferMerge(organisation)) return

      const query = new URLSearchParams({ depth: '0', limit: '200', sort: 'name' })
      query.set('where[id][not_equals]', found.id)
      query.set('where[mergedInto][exists]', 'false')
      if (tenant !== null) query.set('where[tenant][equals]', String(tenant))

      const others = await fetch(`/api/${encodeURIComponent(found.slug)}?${query.toString()}`, {
        credentials: 'same-origin',
      })
      if (!others.ok) return

      setOptions(((await others.json()) as { docs?: Organisation[] }).docs ?? [])
      setCurrent(found)
    }

    load().catch(() => {})
  }, [])

  if (!current || options.length === 0) return null

  const merge = async () => {
    const chosen = options.find((option) => String(option.id) === target)
    if (!chosen) return

    if (
      !window.confirm(
        `Merge this organisation into “${chosen.name ?? chosen.id}”? Its jobs, members, orders and credits move there, and this one is hidden. This cannot be undone here.`,
      )
    ) {
      return
    }

    setBusy(true)
    setError(null)

    try {
      const response = await fetch(`/api/${encodeURIComponent(current.slug)}/${encodeURIComponent(current.id)}/merge`, {
        body: JSON.stringify({ targetId: chosen.id }),
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', [CSRF_HEADER]: 'confirm' },
        method: 'POST',
      })

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as null | { error?: { message?: string } }
        setError(body?.error?.message ?? 'Could not merge the organisations.')

        return
      }

      // The survivor is the page to look at now.
      window.location.assign(`${window.location.pathname.replace(/[^/]+\/?$/, '')}${encodeURIComponent(String(chosen.id))}`)
    } catch {
      setError('Could not merge the organisations.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
      <label htmlFor="merge-organisation-target" style={{ margin: 0 }}>
        Merge into
      </label>
      <select
        disabled={busy}
        id="merge-organisation-target"
        onChange={(event) => setTarget(event.target.value)}
        value={target}
      >
        <option value="">Pick the organisation to keep</option>
        {options.map((option) => (
          <option key={String(option.id)} value={String(option.id)}>
            {option.name ?? option.id}
          </option>
        ))}
      </select>
      <button
        className="btn btn--style-secondary btn--size-medium"
        disabled={busy || target === ''}
        onClick={() => void merge()}
        style={{ cursor: 'pointer' }}
        title="Moves jobs, members, orders and credits to the chosen organisation and clears the duplicate flags."
        type="button"
      >
        Merge organisations
      </button>
      {error ? (
        <span role="alert" style={{ color: 'var(--theme-error-500)' }}>
          {error}
        </span>
      ) : null}
    </div>
  )
}
