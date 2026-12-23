import { describe, expect, it, vi } from 'vitest'

import { listingResponse } from './listing-response'

const taxonomies = { 'job-categories': [], 'job-types': [], locations: [], 'salary-bands': [] } as Record<string, unknown[]>

const cms = {
  find: vi.fn(async () => ({ docs: [], hasNextPage: false, hasPrevPage: false, limit: 20, page: 1, totalDocs: 0, totalPages: 1 })),
  findAll: vi.fn(async (collection: string) => taxonomies[collection] ?? []),
} as never

const banner = {
  alt: 'Hire local',
  blockType: 'banner',
  desktopImage: { height: 200, id: 1, url: '/media/wide.png', width: 1200 },
}

describe('listingResponse @S-003', () => {
  it('draws the header banner on the listing, which renders in its own container', async () => {
    const response = await listingResponse({
      cms,
      headerBanner: async () => banner as never,
      origin: 'https://vanuatuwok.vu',
      request: new Request('https://vanuatuwok.vu/jobs'),
      segments: [],
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toContain('/media/wide.png')
  })

  it('still draws the listing when the site has no banner', async () => {
    const response = await listingResponse({
      cms,
      headerBanner: async () => null,
      origin: 'https://vanuatuwok.vu',
      request: new Request('https://vanuatuwok.vu/jobs'),
      segments: [],
    })

    const html = await response.text()
    expect(html).not.toContain('rp-banner')
    expect(html).toContain('<h1')
  })
})
