import { describe, expect, it } from 'vitest'

import { createMemoryContentVersionStore } from '@mission-control/content-cache'

import { cacheRulesFor, isCacheablePath, servePublic } from './public-cache'

const request = (path: string, method = 'GET') => new Request(`https://vanuatuwok.vu${path}`, { method })
const render = async () => new Response('<p>page</p>', { headers: { 'content-type': 'text/html' } })

describe('which paths the public edge cache serves @S-242', () => {
  it.each([
    ['/', true],
    ['/about/team', true],
    ['/jobs', false],
    ['/jobs/category/trades', false],
    ['/jobs/type/full-time', false],
    ['/jobs/chef-vila', true],
    ['/jobseekers', true],
    ['/account', false],
    ['/alerts/manage', false],
    ['/employer/sign-up', false],
    ['/jobs/chef-vila/apply', false],
    ['/account/view-as', false],
    ['/api/me', false],
    ['/health', false],
    ['/listing-view', false],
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

  it('leaves a form page and its query alone, so ?error and ?returnTo reach the page @S-241', () => {
    const request = (path: string) => new Request(`https://vanuatuwok.vu${path}`)

    expect(servePublic({ env, next: render, request: request('/employer/sign-up?error=taken&returnTo=%2Fjobs') })).toBeNull()
    expect(servePublic({ env, next: render, request: request('/jobs/chef-vila/apply?error=1') })).toBeNull()
  })

  it('leaves a form result alone, so the contact page still says "sent" after the redirect @S-005 @S-241', () => {
    const request = (path: string) => new Request(`https://vanuatuwok.vu${path}`)

    expect(servePublic({ env, next: render, request: request('/contact?form=sent') })).toBeNull()
    expect(servePublic({ env, next: render, request: request('/contact?form=error&reason=turnstile') })).toBeNull()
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
  it('leaves the job listing to the listing and gives a job page no parameters', () => {
    expect(cacheRulesFor('/jobs/chef-vila')).toEqual([])
  })

  it('gives the organisation directory type and size, and every other page nothing', () => {
    expect(cacheRulesFor('/organisations').map((rule) => rule.name)).toEqual(['type', 'size'])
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

describe('a taxonomy listing under /jobs keeps its own query @S-024 @S-241', () => {
  const env = { CONTENT_CACHE: createMemoryContentVersionStore() }

  it.each(['/jobs/trades?page=2', '/jobs/vila?q=welder', '/jobs/vila/trades?page=3', '/jobs/trades?type=full-time&posted=week'])(
    'does not 301 %s to its bare path',
    (path) => {
      expect(servePublic({ env, next: render, request: request(path) })).toBeNull()
    },
  )

  it('still drops a junk query on a job page', async () => {
    const response = await servePublic({ env, next: render, request: request('/jobs/chef-vila?junk=1') })

    expect(response?.status).toBe(301)
    expect(response?.headers.get('location')).toBe('/jobs/chef-vila')
  })
})
