import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })

describe('page referrer policy (PJ-71)', () => {
  // A browser sends `Origin: null` on a form POST from a page served with `no-referrer`, and the
  // site's POST handlers refuse anything but their own origin (`isSameOriginPost`), so every such
  // form answered 403 for real visitors: the job form, checkout, accept-invite and more. `same-origin`
  // (or `origin`, for pages with a token in the URL) still sends no referrer path to other sites.
  it('no page is served with no-referrer', () => {
    const pages = files(join(__dirname, 'pages')).filter((path) => path.endsWith('.astro'))
    expect(pages.length).toBeGreaterThan(0)
    const offenders = pages.filter((path) => /referrer-policy['"],\s*['"]no-referrer/.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })

  // These two carry a one-time token in the URL. `same-origin` would send that URL as the Referer
  // of their own form POST, into request logs; `origin` sends the site's origin only, and a
  // browser still sends the real `Origin` header (only `no-referrer` makes it `null`).
  it('pages with a token in the URL send only the origin as referrer', () => {
    for (const page of ['account/sign-in/verify.astro', 'account/accept-invite/index.astro']) {
      expect(readFileSync(join(__dirname, 'pages', page), 'utf8'), page).toMatch(/referrer-policy['"],\s*['"]origin['"]/)
    }
  })
})
