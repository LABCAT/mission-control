// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

const formHTML = `<form data-save-job="7" data-saved-label="Saved"><button>Save</button></form>
<form data-save-job="8"><button>Save</button></form>`

const load = async () => {
  vi.resetModules()

  return (await import('./state')).markSavedJobs
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.cookie = 'signed_in=; Max-Age=0'
  document.body.innerHTML = ''
})

describe('saved state on the save buttons @S-053', () => {
  it('does not call the site at all for a guest', async () => {
    const spy = vi.fn()
    vi.stubGlobal('fetch', spy)
    document.body.innerHTML = formHTML
    ;(await load())()
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(spy).not.toHaveBeenCalled()
  })

  it('marks only the saved jobs for a signed-in seeker', async () => {
    const spy = vi.fn(async () => Response.json({ ids: ['7'] }))
    vi.stubGlobal('fetch', spy)
    document.cookie = 'signed_in=1'
    document.body.innerHTML = formHTML
    ;(await load())()
    await vi.waitFor(() => expect(document.querySelector('form')?.dataset.saved).toBe('true'))

    const [saved, other] = [...document.querySelectorAll('button')]
    expect(saved?.textContent).toBe('Saved')
    expect(saved?.disabled).toBe(true)
    expect(other?.textContent).toBe('Save')
    expect(spy).toHaveBeenCalledTimes(1)
  })
})
