import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { legacyRedirect } from '@mission-control/launchpad/redirects'

import { VWOK_SHORTLINKS } from './legacy-shortlinks'

const pagesDir = join(fileURLToPath(new URL('.', import.meta.url)), 'pages')

const filesIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)],
  )

/** The URL patterns `src/pages` serves: `a/[id]/b.astro` is `a/<anything>/b`, `index` is its folder. */
const routes = filesIn(pagesDir)
  .map((file) => relative(pagesDir, file).replace(/\.(astro|ts)$/, '').replace(/(^|\/)index$/, ''))
  .map((route) => new RegExp(`^/${route.replace(/\[\.\.\.[^\]]+\]/g, '.*').replace(/\[[^\]]+\]/g, '[^/]+')}$`))

/** True when a page or endpoint of this app serves the path (the catch-all CMS route aside). */
const served = (path: string): boolean => routes.some((route) => route.test(path) && route.source !== '^/.*$')

/** A seeker sign-up page does not exist yet (listed in PJ-141); every other account target must. */
const KNOWN_MISSING = new Set(['/account/register'])

describe('legacy redirects land on pages the site serves @S-354 @S-357', () => {
  it('sends the legacy login and account pages to real routes (PJ-141: /account/login was a 404)', () => {
    for (const path of ['/login/', '/dashboard/', '/my-profile/', '/edit-job/', '/submit/', '/password-recovery/', '/password-reset/']) {
      const result = legacyRedirect({ pathname: path })
      expect(result, path).toMatchObject({ kind: 'redirect' })
      const location = (result as { location: string }).location
      expect(served(location), `${path} -> ${location}`).toBe(true)
    }
  })

  it('points every account shortlink at a real route', () => {
    for (const [id, target] of VWOK_SHORTLINKS) {
      if (!target.startsWith('/account') || KNOWN_MISSING.has(target)) continue
      expect(served(target), `?p=${id} -> ${target}`).toBe(true)
    }
  })
})
