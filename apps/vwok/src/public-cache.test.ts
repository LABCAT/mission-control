import { afterEach, describe, expect, it, vi } from 'vitest'

import { createMemoryContentVersionStore } from '@mission-control/content-cache'

import { cacheRulesFor, isCacheablePath, servePublic } from './public-cache'

const request = (path: string, method = 'GET') => new Request(`https://vanuatuwok.vu${path}`, { method })
const render = async () => new Response('<p>page</p>', { headers: { 'content-type': 'text/html' } })

describe('which paths the public edge cache serves @S-242', () => {
  it.each([
    ['/', true],
    ['/about/team', true],
    ['/jobs', true],
    ['/jobs/category/trades', true],
    ['/jobs/chef-vila', true],
    ['/jobseekers', true],
    ['/account', false],
    ['/alerts/manage', false],
    ['/account/view-as', false],
    ['/api/me', false],
    ['/health', false],
    ['/_astro/app.abc123.css', false],
    ['/sitemap.xml', false],
    ['/robots.txt', false],
    ['/accountant', true],
  ])('%s -> %s', (path, expected) => expect(isCacheablePath(path)).toBe(expected))
})

describe('servePublic @S-241', () => {
  const env = { CONTENT_CACHE: createMemoryContentVersionStore() }

  it('leaves a POST, an account page and /health alone', () => {
    expect(servePublic({ env, next: render, request: request('/', 'POST') })).toBeNull()
    expect(servePublic({ env, next: render, request: request('/account') })).toBeNull()
    expect(servePublic({ env, next: render, request: request('/health') })).toBeNull()
  })

  it('301s a junk query to the canonical path before rendering', async () => {
    let rendered = false
    const response = await servePublic({
      env,
      next: async () => ((rendered = true), render()),
      request: request('/about?junk=1'),
    })

    expect(response?.status).toBe(301)
    expect(response?.headers.get('location')).toBe('/about')
    expect(rendered).toBe(false)
  })

  it('keeps tracking parameters: no redirect, the page renders', async () => {
    const response = await servePublic({ env, next: render, request: request('/about?utm_source=chatgpt.com') })

    expect(response?.status).toBe(200)
  })
})

describe('directory filters that do not exist @S-241', () => {
  it('301s ?type=asdf123 on the organisation directory but keeps a real type', async () => {
    const env = { CONTENT_CACHE: createMemoryContentVersionStore() }

    const junk = await servePublic({ env, next: render, request: request('/organisations?type=asdf123') })
    expect(junk?.status).toBe(301)
    expect(junk?.headers.get('location')).toBe('/organisations')

    const real = await servePublic({ env, next: render, request: request('/organisations?type=business') })
    expect(real?.status).toBe(200)
  })
})

describe('cache parameter rules by path @S-241', () => {
  it('gives the job listing its filters and a job page none', () => {
    expect(cacheRulesFor('/jobs').map((rule) => rule.name)).toContain('category')
    expect(cacheRulesFor('/jobs/category/trades').map((rule) => rule.name)).toContain('page')
    expect(cacheRulesFor('/jobs/chef-vila')).toEqual([])
  })

  it('gives the organisation directory type and size, and every other page nothing', () => {
    expect(cacheRulesFor('/organisations').map((rule) => rule.name)).toEqual(['type', 'size'])
    expect(cacheRulesFor('/jobs', { category: ['trades'], location: [], type: [] })[1]).toMatchObject({
      allowed: ['trades'],
      name: 'category',
    })
    expect(cacheRulesFor('/organisations/')).toHaveLength(2)
    expect(cacheRulesFor('/about')).toEqual([])
  })

  it('301s a bogus parameter on a plain page instead of minting a duplicate entry', async () => {
    const env = { CONTENT_CACHE: createMemoryContentVersionStore() }
    const response = await servePublic({ env, next: render, request: request('/about?type=bogus') })

    expect(response?.status).toBe(301)
    expect(response?.headers.get('location')).toBe('/about')
  })
})

describe('no CMS call before a redirect @S-241', () => {
  const env = { CMS_URL: 'https://cms.example.test', CONTENT_CACHE: createMemoryContentVersionStore(), SITE_KEY: 'key' }
  const stubFetch = () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 500 }))
    vi.stubGlobal('fetch', fetcher)
    return fetcher
  }
  afterEach(() => vi.unstubAllGlobals())

  it('redirects junk on a listing without asking the CMS for its taxonomy', async () => {
    const fetcher = stubFetch()
    const response = await servePublic({ env, next: render, request: request('/jobs?category=trades&junk=1') })

    expect(response?.status).toBe(301)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('does not ask for the taxonomy when the listing carries no taxonomy filter', async () => {
    const fetcher = stubFetch()
    await servePublic({ env, next: render, request: request('/jobs?utm_source=x&page=2') })

    expect(fetcher).not.toHaveBeenCalled()
  })

  it('asks for the taxonomy only for a canonical listing request with a taxonomy filter', async () => {
    const fetcher = stubFetch()
    await servePublic({ env, next: render, request: request('/jobs?category=trades') })

    expect(fetcher).toHaveBeenCalled()
  })
})
