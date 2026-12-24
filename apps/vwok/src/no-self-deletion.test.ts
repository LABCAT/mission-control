import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const here = fileURLToPath(new URL('.', import.meta.url))

const filesUnder = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)

    return statSync(path).isDirectory() ? filesUnder(path) : [path]
  })

describe('no self-service account deletion @S-083', () => {
  const pages = filesUnder(join(here, 'pages'))

  it('has no page or route for deleting an account', () => {
    const routes = pages.map((file) => relative(join(here, 'pages'), file))

    expect(routes.filter((route) => /delete|close-account|deactivate|remove-account|erase/i.test(route))).toEqual([])
    // The account area exists, so the check is looking at the right folder.
    expect(routes).toContain('account/index.astro')
  })

  it('offers no Delete me control anywhere on the public site or in the account area', () => {
    const offending = [...pages, ...filesUnder(join(here, '../../../packages/launchpad/src/components'))]
      .filter((file) => file.endsWith('.astro'))
      .filter((file) =>
        /delete\s+(me|my\s+account|your\s+account|account)|close\s+(my|your)\s+account|remove\s+(my|your)\s+account|deactivate\s+(my|your)\s+account/i.test(
          readFileSync(file, 'utf8'),
        ),
      )
      .map((file) => relative(here, file))

    expect(offending).toEqual([])
  })

  it('tells nobody to delete their account from the site, and posts nothing to a delete endpoint', () => {
    const handlers = filesUnder(here)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) => /\/(account|me|users?)\/[^'"`\s]*(delete|anonymi[sz]e|erase)/i.test(readFileSync(file, 'utf8')))
      .map((file) => relative(here, file))

    expect(handlers).toEqual([])
  })
})
