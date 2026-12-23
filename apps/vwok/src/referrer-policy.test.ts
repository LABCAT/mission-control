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
  // still sends no referrer to other sites, which is what these pages need.
  it('no page is served with no-referrer', () => {
    const pages = files(join(__dirname, 'pages')).filter((path) => path.endsWith('.astro'))
    expect(pages.length).toBeGreaterThan(0)
    const offenders = pages.filter((path) => /referrer-policy['"],\s*['"]no-referrer/.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })
})
