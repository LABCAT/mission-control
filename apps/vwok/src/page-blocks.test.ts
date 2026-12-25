import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./pages/[...path].astro', import.meta.url), 'utf8')

describe('the blocks a CMS page can draw @S-005', () => {
  // The contact page is a form block then a map block. A block with no renderer is skipped, so
  // dropping either line would leave /contact with no form and nothing to say why.
  it('has a renderer for the form and map blocks the contact page is made of', () => {
    expect(source).toMatch(/\bform: FormBlock\b/)
    expect(source).toMatch(/\bmap: MapBlock\b/)
  })
})
