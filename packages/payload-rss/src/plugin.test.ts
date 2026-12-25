import type { Config, PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { rssPlugin } from './plugin'

const cfg = (value: object): Config => value as unknown as Config

const feed = {
  channel: () => ({ description: 'd', link: '/', title: 'News' }),
  collection: 'posts',
  mapItem: (doc: { slug: string; title: string }) => ({ link: `/news/${doc.slug}`, title: doc.title }),
  origin: () => 'https://site.example',
  path: '/feeds/news.xml' as const,
  where: () => ({ _status: { equals: 'published' } }),
}

const request = (find: ReturnType<typeof vi.fn>): PayloadRequest => {
  const req = new Request('https://site.example/api/feeds/news.xml') as PayloadRequest
  Object.assign(req, { payload: { find }, locale: 'en' })
  return req
}

describe('rssPlugin @S-408', () => {
  it('adds one GET endpoint per feed and keeps the rest of the config', () => {
    const config = rssPlugin({ feeds: [feed] })(cfg({ endpoints: [{ handler: () => new Response(), method: 'get', path: '/x' }] }))
    expect(config.endpoints?.map((endpoint) => endpoint.path)).toEqual(['/x', '/feeds/news.xml'])
    expect(config.endpoints?.[1]?.method).toBe('get')
  })

  it('does nothing when disabled and refuses a path that is taken', () => {
    expect(rssPlugin({ enabled: false, feeds: [feed] })(cfg({})).endpoints).toBeUndefined()
    const taken = cfg({ endpoints: [{ handler: () => new Response(), method: 'get', path: '/feeds/news.xml' }] })
    expect(() => rssPlugin({ feeds: [feed] })(taken)).toThrow('already an endpoint')
  })

  it("queries the host's collection and where, with the caller's access rules, and serves the result", async () => {
    const find = vi.fn(async () => ({ docs: [{ slug: 'hello', title: 'Hello & bye' }] }))
    const config = rssPlugin({ feeds: [feed] })(cfg({}))
    const response = await config.endpoints![0]!.handler(request(find))

    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'posts',
        limit: 20,
        overrideAccess: false,
        where: { _status: { equals: 'published' } },
      }),
    )
    expect(response.headers.get('content-type')).toBe('application/rss+xml; charset=utf-8')
    const xml = await response.text()
    expect(xml).toContain('<link>https://site.example/news/hello</link>')
    expect(xml).toContain('Hello &amp; bye')
  })
})
