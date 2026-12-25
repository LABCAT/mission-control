import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const src = fileURLToPath(new URL('.', import.meta.url))

const astroFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? astroFiles(join(dir, entry.name)) : entry.name.endsWith('.astro') ? [join(dir, entry.name)] : [],
  )

describe('tables on a phone @S-002', () => {
  // PJ-141: Rocketship's Table does not scroll, so /account/team was 64px wider than a phone.
  it('keeps every table inside a scrolling wrapper', () => {
    for (const file of astroFiles(src)) {
      const source = readFileSync(file, 'utf8')
      const tables = source.match(/<Table\b/g)?.length ?? 0
      if (tables === 0) continue

      const wrapped = source.match(/<div class="table-scroll">\s*<Table\b/g)?.length ?? 0
      expect(wrapped, file).toBe(tables)
      expect(source, file).toMatch(/\.table-scroll\s*\{\s*overflow-x:\s*auto/)
    }
  })
})
