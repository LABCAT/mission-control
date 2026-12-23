import { describe, expect, it, vi } from 'vitest'

vi.mock('./env', async (original) => ({
  ...(await original<typeof import('./env')>()),
  siteEnv: async () => ({ PUBLIC_TURNSTILE_SITE_KEY: ' 0x4AAAAAAAAAAAAAAAAAAAAA ', SITE_KEY: 'sk_secret' }),
}))

const { listingResponse } = await import('./listing-response')

const categories = [{ id: 1, name: 'Hospitality', slug: 'hospitality' }]

const cms = {
  find: vi.fn(async () => ({
    docs: [],
    hasNextPage: false,
    hasPrevPage: false,
    limit: 20,
    page: 1,
    totalDocs: 0,
    totalPages: 1,
  })),
  findAll: vi.fn(async (collection: string) => (collection === 'job-categories' ? categories : [])),
} as never

describe('the listing response carries the alert form @S-373', () => {
  it('draws "Get these jobs by email" with the deployment\'s public Turnstile key, and never the site key @S-373 @S-372', async () => {
    const response = await listingResponse({
      cms,
      origin: 'https://vanuatuwok.vu',
      request: new Request('https://vanuatuwok.vu/jobs?q=cook'),
      segments: [],
    })
    const html = await response.text()

    expect(response.status).toBe(200)
    expect(html).toContain('Get these jobs by email')
    expect(html).toMatch(/<input type="hidden" name="q" value="cook"/)
    expect(html).toContain('&quot;sitekey&quot;:&quot;0x4AAAAAAAAAAAAAAAAAAAAA&quot;')
    // The page is held at the edge for every visitor: it must hold nothing private.
    expect(html).not.toContain('sk_secret')
  })

  it('does the same for a section page @S-373', async () => {
    const response = await listingResponse({
      cms,
      origin: 'https://vanuatuwok.vu',
      request: new Request('https://vanuatuwok.vu/jobs/hospitality'),
      segments: ['hospitality'],
    })

    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toMatch(/<input type="hidden" name="category" value="hospitality"/)
    expect(html).toContain('action="/alerts/subscribe"')
  })
})
