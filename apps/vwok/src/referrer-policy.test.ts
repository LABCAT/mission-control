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

  // A page with a one-time token in the URL. `same-origin` would send that URL as the Referer
  // of its own form POST, into request logs; `origin` sends the site's origin only, and a
  // browser still sends the real `Origin` header (only `no-referrer` makes it `null`).
  it('every page that reads a token from the URL sends only the origin as referrer', () => {
    const pages = files(join(__dirname, 'pages')).filter((path) => path.endsWith('.astro'))
    const withToken = pages.filter((path) => /searchParams\.get\(['"]token['"]\)/.test(readFileSync(path, 'utf8')))
    // The three that exist today; a new one is covered by the check below as well.
    expect(withToken.length).toBeGreaterThanOrEqual(3)
    const wrong = withToken.filter((path) => !/referrer-policy['"],\s*['"]origin['"]/.test(readFileSync(path, 'utf8')))
    expect(wrong).toEqual([])
  })
})
