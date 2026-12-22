/**
 * Saved state for the save buttons (PJ-83). Public pages are cached, so the buttons cannot say
 * "Saved" in the HTML. Instead, a signed-in seeker (the `signed_in=1` hint cookie) fetches the
 * ids of their saved jobs once, when the browser is idle, and the matching buttons change. A
 * guest never makes the request, so public pages cost them nothing.
 */
import { whenIdle } from '../viewed-jobs/idle'

const SIGNED_IN = /(?:^|;\s*)signed_in=1(?:;|$)/
let started = false

export const markSavedJobs = (): void => {
  if (started || typeof document === 'undefined' || !SIGNED_IN.test(document.cookie)) return
  if (!document.querySelector('form[data-save-job]')) return
  started = true

  whenIdle(() => {
    void fetch('/account/saved/ids', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: null | { ids?: unknown[] }) => {
        const ids = new Set((body?.ids ?? []).map(String))
        for (const form of document.querySelectorAll<HTMLFormElement>('form[data-save-job]')) {
          if (!ids.has(form.dataset.saveJob ?? '')) continue
          const button = form.querySelector('button')
          if (!button) continue
          button.textContent = form.dataset.savedLabel || 'Saved'
          button.disabled = true
          form.dataset.saved = 'true'
        }
      })
      .catch(() => {})
  })
}
