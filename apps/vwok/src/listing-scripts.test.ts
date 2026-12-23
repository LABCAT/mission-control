import { describe, expect, it } from 'vitest'

import { listingResponse } from './listing-response'

const cms = {
  find: async () => ({ docs: [], hasNextPage: false, hasPrevPage: false, limit: 20, page: 1, totalDocs: 0, totalPages: 1 }),
  findAll: async () => [],
} as never

const draw = async (path: string) =>
  (
    await listingResponse({
      cms,
      headerBanner: async () => null,
      origin: 'https://vanuatuwok.vu',
      request: new Request(`https://vanuatuwok.vu${path}`),
      segments: [],
    })
  ).text()

describe('scripts on the container-rendered listing @S-007', () => {
  it('has no script with a src: the container has no bundle manifest, so one would be a source path that 404s', async () => {
    const html = await draw('/jobs')

    const tags = html.match(/<script\b[^>]*>/g) ?? []
    expect(tags.length).toBeGreaterThan(0)
    for (const tag of tags) {
      expect(tag, tag).not.toMatch(/\bsrc=/)
      expect(tag, tag).not.toMatch(/type="module"/)
    }
    // The source-path shapes Astro emits for a hoisted script, whatever attribute carries them.
    expect(html).not.toMatch(/\?astro&type=script|\.astro\?|\/home\/|\/src\/components\//)
  })

  it('still carries the recently viewed script, inline, so the list works', async () => {
    const html = await draw('/jobs')

    expect(html).toMatch(/<section[^>]*data-recently-viewed[^>]*hidden/)
    expect(html).toContain("localStorage.getItem('lp:viewed-jobs')")
  })

  it('is the same on a filtered page', async () => {
    const html = await draw('/jobs?q=chef')

    expect(html).not.toMatch(/<script\b[^>]*\bsrc=/)
  })
})
