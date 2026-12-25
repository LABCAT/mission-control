import type { CacheLike } from '@mission-control/launchpad/cms'
import { describe, expect, it, vi } from 'vitest'

import { jobFeedItem, siteFeed, type FeedCms } from './feed'
import { GET as jobsRoute } from './pages/feed/jobs.xml'
import { GET as voluntaryRoute } from './pages/feed/voluntary-jobs.xml'

const NOW = new Date('2026-06-01T00:00:00Z')
const SITE = 'https://vanuatuwok.vu'
const ENV = { CMS_URL: 'https://cms.example.com', SITE_KEY: 'sk_test' }

type Doc = Record<string, any>

/** The few `where` shapes the feed uses, evaluated against plain documents. */
const matches = (doc: Doc, where: Record<string, any>): boolean => {
  if (where.and) return where.and.every((part: Record<string, any>) => matches(doc, part))
  if (where.or) return where.or.some((part: Record<string, any>) => matches(doc, part))
  return Object.entries(where).every(([field, condition]) => {
    const value = field === 'jobType' ? (doc.jobType?.id ?? doc.jobType ?? null) : doc[field]
    const [[op, expected]] = Object.entries(condition as Record<string, any>)
    switch (op) {
      case 'equals': return value === expected
      case 'in': return expected.includes(value)
      case 'not_in': return !expected.includes(value)
      case 'exists': return expected ? value != null : value == null
      case 'greater_than': return value != null && value > expected
      default: throw new Error(`unhandled operator ${op}`)
    }
  })
}

/** A CMS that only answers for the tenant that owns the site key, as the real one does. */
const tenantCms = (jobs: Doc[], types: Doc[] = [{ id: 20, isVolunteer: false }, { id: 21, isVolunteer: true }]): FeedCms & { find: ReturnType<typeof vi.fn> } => ({
  find: vi.fn(async (_collection: string, options: any) => ({
    docs: jobs
      .filter((job) => matches(job, options.where))
      .toSorted((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))
      .slice(0, options.limit),
  })),
  findAll: async () => types,
})

const job = (slug: string, extra: Doc = {}): any => ({
  companyName: 'Acme',
  descriptionText: 'Plain description',
  expiresAt: '2026-07-01T00:00:00.000Z',
  id: slug.length,
  jobType: { id: 20, isVolunteer: false, name: 'Full time' },
  location: [{ id: 1, name: 'Port Vila' }],
  publishedAt: '2026-05-20T00:00:00.000Z',
  slug,
  status: 'published',
  title: `Job ${slug}`,
  ...extra,
})

const memoryCache = (): CacheLike => {
  const store = new Map<string, Response>()
  return {
    match: async (request: Request) => store.get(request.url)?.clone(),
    put: async (request: Request, response: Response) => void store.set(request.url, response),
  }
}

const get = (path: string, init: RequestInit = {}) => new Request(`${SITE}${path}`, init)

const run = (cms: FeedCms, kind: 'jobs' | 'voluntary' = 'jobs', extra: Partial<Parameters<typeof siteFeed>[0]> = {}) =>
  siteFeed({
    cache: memoryCache(),
    cms,
    env: ENV,
    kind,
    now: NOW,
    request: get(kind === 'jobs' ? '/feed/jobs.xml' : '/feed/voluntary-jobs.xml'),
    siteUrl: SITE,
    ...extra,
  })

describe('job feed @S-408', () => {
  it('lists published, unexpired jobs as RSS with absolute links on the site origin', async () => {
    const cms = tenantCms([
      job('chef', { displayedSalary: 'VUV 100,000', categories: [{ id: 1, name: 'Hospitality' }] }),
      job('draft-one', { status: 'draft' }),
      job('pending-one', { status: 'pending' }),
      job('expired-status', { status: 'expired' }),
      job('past-expiry', { expiresAt: '2026-05-31T23:59:59.000Z' }),
      job('no-expiry', { expiresAt: null, publishedAt: '2026-05-01T00:00:00.000Z' }),
    ])
    const response = await run(cms)
    const xml = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/rss+xml; charset=utf-8')
    expect(xml).toContain('<rss version="2.0"')
    expect(xml).toContain(`<link>${SITE}/jobs/chef</link>`)
    expect(xml).toContain(`<link>${SITE}/jobs/no-expiry</link>`)
    expect(xml).toContain('<title>Job chef – Acme</title>')
    expect(xml).toContain('Location: Port Vila')
    expect(xml).toContain('Salary: VUV 100,000')
    expect(xml).toContain('<category>Full time</category>')
    expect(xml).toContain('<category>Hospitality</category>')
    expect(xml).toContain('<pubDate>Wed, 20 May 2026 00:00:00 GMT</pubDate>')
    expect(xml).toContain(`<atom:link href="${SITE}/feed/jobs.xml" rel="self"`)
    for (const hidden of ['draft-one', 'pending-one', 'expired-status', 'past-expiry']) expect(xml).not.toContain(hidden)
    expect([...xml.matchAll(/<link>([^<]+)<\/link>/g)].every(([, url]) => url!.startsWith(`${SITE}/`))).toBe(true)
  })

  it('asks the CMS for live jobs only, newest first, capped at 20', async () => {
    const cms = tenantCms([job('a')])
    await run(cms)
    const [collection, options] = cms.find.mock.calls[0]!
    expect(collection).toBe('jobs')
    expect(options.limit).toBe(20)
    expect(options.sort).toEqual(['-publishedAt', '-id'])
    expect(JSON.stringify(options.where)).toContain('"status":{"equals":"published"}')
    expect(JSON.stringify(options.where)).toContain('"expiresAt":{"greater_than":"2026-06-01T00:00:00.000Z"}')
  })

  it('never serves a draft or expired job even if the CMS ignores the filter @S-408', async () => {
    const cms: FeedCms = {
      find: async () => ({ docs: [job('draft', { status: 'draft' }), job('old', { expiresAt: '2020-01-01T00:00:00Z' }), job('ok')] }),
      findAll: async () => [],
    }
    const xml = await (await run(cms)).text()
    expect(xml).toContain('/jobs/ok<')
    expect(xml).not.toContain('/jobs/draft')
    expect(xml).not.toContain('/jobs/old')
  })

  it('keeps tenants apart: each site key sees only its tenant, and links never cross domains', async () => {
    const wok = tenantCms([job('wok-chef', { title: 'Wok chef' })])
    const other = tenantCms([job('other-driver', { title: 'Other driver' })])

    const wokXml = await (await run(wok, 'jobs', { siteUrl: 'https://vanuatuwok.vu' })).text()
    const otherXml = await (
      await run(other, 'jobs', {
        request: new Request('https://jobs.other.example/feed/jobs.xml'),
        siteUrl: 'https://jobs.other.example',
      })
    ).text()

    expect(wokXml).toContain('https://vanuatuwok.vu/jobs/wok-chef')
    expect(wokXml).not.toContain('other')
    expect(otherXml).toContain('https://jobs.other.example/jobs/other-driver')
    expect(otherXml).not.toContain('vanuatuwok.vu/jobs')
    expect(otherXml).not.toContain('wok-chef')
  })

  it('escapes markup and ampersands in every job field', async () => {
    const cms = tenantCms([
      job('x', {
        companyName: 'R&D <Labs> "Ltd"',
        descriptionText: '</description><script>alert(1)</script> & more',
        displayedSalary: '<b>VUV</b> 5 & 6',
        location: [{ id: 1, name: "Port Vila & O'Brien" }],
        title: 'Chef <img src=x onerror=alert(1)>',
      }),
    ])
    const xml = await (await run(cms)).text()

    expect(xml).not.toContain('<script>')
    expect(xml).not.toContain('<img')
    expect(xml).not.toContain('<b>')
    expect(xml).toContain('R&amp;D &lt;Labs&gt; &quot;Ltd&quot;')
    expect(xml).toContain('Port Vila &amp; O&apos;Brien')
    expect(xml).toContain('&lt;/description&gt;&lt;script&gt;')
  })

  it('splits voluntary roles from paid ones', async () => {
    const cms = tenantCms([
      job('paid'),
      job('volunteer', { jobType: { id: 21, isVolunteer: true, name: 'Voluntary' } }),
      job('untyped', { jobType: null }),
    ])
    const paid = await (await run(cms, 'jobs')).text()
    const voluntary = await (await run(cms, 'voluntary')).text()

    expect(paid).toContain('/jobs/paid<')
    expect(paid).toContain('/jobs/untyped<')
    expect(paid).not.toContain('/jobs/volunteer')
    expect(voluntary).toContain('/jobs/volunteer<')
    expect(voluntary).not.toContain('/jobs/paid')
    expect(voluntary).toContain('<title>Vanuatu Wok – Voluntary jobs</title>')
  })

  it('answers an empty voluntary feed without querying jobs when the site has no voluntary type', async () => {
    const cms = tenantCms([job('paid')], [{ id: 20, isVolunteer: false }])
    const xml = await (await run(cms, 'voluntary')).text()
    expect(xml).not.toContain('<item>')
    expect(cms.find).not.toHaveBeenCalled()
  })

  it('caps the feed at 20 items', async () => {
    const jobs = Array.from({ length: 45 }, (_, index) => job(`j${index}`, { publishedAt: `2026-05-${String((index % 28) + 1).padStart(2, '0')}T00:00:00.000Z` }))
    const xml = await (await run(tenantCms(jobs))).text()
    expect(xml.match(/<item>/g)).toHaveLength(20)
  })

  it('is cached like a page: short browser max-age, and the second request skips the CMS', async () => {
    const cms = tenantCms([job('a')])
    const cache = memoryCache()
    const first = await run(cms, 'jobs', { cache })
    const second = await run(cms, 'jobs', { cache })

    expect(first.headers.get('cache-control')).toBe('public, max-age=60')
    expect(second.headers.get('cache-control')).toBe('public, max-age=60')
    expect(cms.find).toHaveBeenCalledTimes(1)
    expect(await second.text()).toContain('/jobs/a<')
  })

  it('301s a feed URL carrying stray query parameters to the bare feed', async () => {
    const response = await run(tenantCms([]), 'jobs', { request: get('/feed/jobs.xml?foo=bar') })
    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe('/feed/jobs.xml')
  })

  it('answers 404 when the CMS or the canonical origin is missing, and 503 when the CMS fails, never an empty feed', async () => {
    expect((await siteFeed({ env: {}, kind: 'jobs', request: get('/feed/jobs.xml'), siteUrl: SITE })).status).toBe(404)
    expect((await siteFeed({ cms: tenantCms([]), env: ENV, kind: 'jobs', request: get('/feed/jobs.xml'), siteUrl: null })).status).toBe(404)

    const cache = memoryCache()
    const failing: FeedCms = { find: async () => Promise.reject(new Error('cms down')), findAll: async () => [] }
    const down = await run(failing, 'jobs', { cache })
    expect(down.status).toBe(503)
    expect(down.headers.get('cache-control')).toBe('no-store')
    expect(down.headers.get('retry-after')).toBe('60')
    // The failure was not stored: the next request reaches a working CMS.
    expect((await run(tenantCms([job('a')]), 'jobs', { cache })).status).toBe(200)
  })

  it('serves both routes from the Astro entry points', async () => {
    for (const route of [jobsRoute, voluntaryRoute]) {
      const response = await route({ request: get('/feed/x.xml'), site: undefined } as never)
      expect(response.status).toBe(404)
    }
  })
})

describe('jobFeedItem @S-408', () => {
  it('leaves out noindex jobs and jobs without a title or slug', () => {
    expect(jobFeedItem(job('a', { seo: { noIndex: true } }), NOW)).toBeNull()
    expect(jobFeedItem(job('a', { title: ' ' }), NOW)).toBeNull()
    expect(jobFeedItem(job('', {}), NOW)).toBeNull()
  })

  it('encodes the slug in the link', () => {
    expect(jobFeedItem(job('café & co'), NOW)?.link).toBe('/jobs/caf%C3%A9%20%26%20co')
  })

  it('shortens a long description to a teaser', () => {
    const item = jobFeedItem(job('a', { descriptionText: 'word '.repeat(400) }), NOW)
    expect(item!.description!.length).toBeLessThan(560)
    expect(item!.description).toContain('…')
  })
})
