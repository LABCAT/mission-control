import { describe, expect, it, vi } from 'vitest'

import { createFeedHandler, DEFAULT_FEED_LIMIT, MAX_FEED_LIMIT } from './handler'
import { absoluteOnOrigin } from './urls'

type Doc = { slug: string; tenant: string; title: string }
type Ctx = { host: string; tenant: string }

const store: Doc[] = [
  { slug: 'a-1', tenant: 'a', title: 'Alpha one' },
  { slug: 'a-2', tenant: 'a', title: 'Alpha two & <more>' },
  { slug: 'b-1', tenant: 'b', title: 'Beta secret' },
]

/** A host that scopes by tenant in its own query, the way a multi-tenant host must. */
const makeHandler = (overrides: Partial<Parameters<typeof createFeedHandler<Doc, Ctx>>[0]> = {}) =>
  createFeedHandler<Doc, Ctx>({
    channel: ({ host }) => ({ description: 'd', link: '/', title: `Jobs at ${host}` }),
    find: ({ tenant }, limit) => store.filter((doc) => doc.tenant === tenant).slice(0, limit),
    mapItem: (doc) => ({ link: `/jobs/${doc.slug}`, title: doc.title }),
    origin: ({ host }) => `https://${host}`,
    ...overrides,
  })

const ask = (handler: ReturnType<typeof makeHandler>, ctx: Ctx, init: RequestInit = {}) =>
  handler(new Request(`https://${ctx.host}/feed.xml?utm=1`, init), ctx)

describe('createFeedHandler @S-402', () => {
  it('serves XML with absolute links on the host the context names, and nothing from another tenant', async () => {
    const handler = makeHandler()
    const a = await ask(handler, { host: 'a.example', tenant: 'a' })
    const b = await ask(handler, { host: 'b.example', tenant: 'b' })
    const aXml = await a.text()
    const bXml = await b.text()

    expect(a.headers.get('content-type')).toBe('application/rss+xml; charset=utf-8')
    expect(aXml).toContain('<link>https://a.example/jobs/a-1</link>')
    expect(aXml).toContain('Alpha two &amp; &lt;more&gt;')
    expect(aXml).not.toContain('Beta')
    expect(aXml).not.toContain('b.example')
    expect(aXml).toContain('<atom:link href="https://a.example/feed.xml" rel="self"')

    expect(bXml).toContain('<link>https://b.example/jobs/b-1</link>')
    expect(bXml).not.toContain('Alpha')
    expect(bXml).not.toContain('a.example')
  })

  it('drops an item whose link leaves the origin, whatever the host mapped', async () => {
    const handler = makeHandler({
      mapItem: (doc) => ({
        link: doc.slug === 'a-1' ? 'https://evil.example/x' : doc.slug === 'a-2' ? '//evil.example/y' : '/ok',
        title: doc.title,
      }),
    })
    const xml = await (await ask(handler, { host: 'a.example', tenant: 'a' })).text()
    expect(xml).not.toContain('evil.example')
    expect(xml).not.toContain('<item>')
  })

  it('leaves out items the mapping returns null for, and never exceeds the limit', async () => {
    const many = Array.from({ length: 300 }, (_, index) => ({ slug: `s${index}`, tenant: 'a', title: `T${index}` }))
    const find = vi.fn((_: Ctx, limit: number) => many.slice(0, limit * 2))
    const handler = makeHandler({ find, limit: 500, mapItem: (doc) => (doc.slug === 's0' ? null : { link: `/${doc.slug}`, title: doc.title }) })
    const xml = await (await ask(handler, { host: 'a.example', tenant: 'a' })).text()
    expect(find).toHaveBeenCalledWith(expect.anything(), MAX_FEED_LIMIT)
    expect(xml.match(/<item>/g)).toHaveLength(MAX_FEED_LIMIT)
    expect(xml).not.toContain('<title>T0</title>')
  })

  it('defaults to 20 items', async () => {
    const find = vi.fn(() => [])
    await ask(makeHandler({ find }), { host: 'a.example', tenant: 'a' })
    expect(find).toHaveBeenCalledWith(expect.anything(), DEFAULT_FEED_LIMIT)
  })

  it('sends cache headers, an ETag, and answers 304 to a matching If-None-Match', async () => {
    const handler = makeHandler({ cacheControl: 'public, max-age=60' })
    const ctx = { host: 'a.example', tenant: 'a' }
    const first = await ask(handler, ctx)
    const etag = first.headers.get('etag')!
    expect(first.headers.get('cache-control')).toBe('public, max-age=60')
    expect(first.headers.get('x-content-type-options')).toBe('nosniff')

    const again = await ask(handler, ctx, { headers: { 'if-none-match': etag } })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
    const changed = await ask(handler, ctx, { headers: { 'if-none-match': '"other"' } })
    expect(changed.status).toBe(200)
  })

  it('answers HEAD without a body and refuses other methods', async () => {
    const handler = makeHandler()
    const ctx = { host: 'a.example', tenant: 'a' }
    const head = await ask(handler, ctx, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const post = await ask(handler, ctx, { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET, HEAD')
  })

  it('lets a failing query throw rather than answering an empty feed', async () => {
    const handler = makeHandler({ find: () => Promise.reject(new Error('down')) })
    await expect(ask(handler, { host: 'a.example', tenant: 'a' })).rejects.toThrow('down')
  })
})

describe('absoluteOnOrigin @S-402', () => {
  it('joins paths and refuses other hosts, schemes and protocol-relative URLs', () => {
    const origin = 'https://a.example'
    expect(absoluteOnOrigin('/jobs/x y', origin)).toBe('https://a.example/jobs/x%20y')
    expect(absoluteOnOrigin('https://a.example/z', origin)).toBe('https://a.example/z')
    expect(absoluteOnOrigin('https://a.example.evil.test/z', origin)).toBeNull()
    expect(absoluteOnOrigin('http://a.example/z', origin)).toBeNull()
    expect(absoluteOnOrigin('//evil.test/z', origin)).toBeNull()
    expect(absoluteOnOrigin('javascript:alert(1)', origin)).toBeNull()
    expect(absoluteOnOrigin('/x', 'not a url')).toBeNull()
  })
})
