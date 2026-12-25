import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { contentVersionKey, createMemoryContentVersionStore } from '@mission-control/content-cache'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import JobsListingView from './components/JobsListingView.astro'
import { jobsListingRoute, sectionCopy, serveJobsListing } from './jobs-listing-route'

const NOW = new Date('2026-11-23T00:00:00Z')

const categories = [
  { id: 1, name: 'Hospitality', slug: 'hospitality' },
  { id: 2, name: 'Trades', slug: 'trades' },
]
const types = [
  { id: 20, isVolunteer: false, name: 'Full time', slug: 'full-time' },
  { id: 22, isVolunteer: true, name: 'Voluntary', slug: 'voluntary' },
]
const locations = [
  { id: 11, name: 'Efate', parent: null, slug: 'efate' },
  { id: 12, name: 'Port Vila', parent: 11, slug: 'port-vila' },
]

const salaryBands = [{ id: 30, name: '50,000 to 100,000 vatu', slug: '50000-100000' }]

const chef = {
  companyName: 'Hotel Vila',
  expiresAt: '2026-12-31T00:00:00Z',
  id: 101,
  jobType: types[0],
  location: locations[1],
  organisation: { id: 201, name: 'Hotel Vila', slug: 'hotel-vila' },
  slug: 'head-chef',
  title: 'Head Chef',
}

/** A CMS with the three taxonomies and a jobs query that answers `docs`, recording the queries. */
const fakeCms = (docs: unknown[] = [chef]) => {
  const find = vi.fn(async () => ({
    docs,
    hasNextPage: false,
    hasPrevPage: false,
    limit: 20,
    page: 1,
    totalDocs: docs.length,
    totalPages: 1,
  }))
  const findAll = vi.fn(async (collection: string) =>
    collection === 'job-categories'
      ? categories
      : collection === 'job-types'
        ? types
        : collection === 'salary-bands'
          ? salaryBands
          : locations,
  )

  return { cms: { find, findAll } as never, find, findAll }
}

const whereOf = (find: ReturnType<typeof fakeCms>['find']): string =>
  JSON.stringify((find.mock.calls[0] as unknown as [string, { where: unknown }])[1].where)

let container: Awaited<ReturnType<typeof AstroContainer.create>>
beforeAll(async () => {
  container = await AstroContainer.create()
})

describe('vwok jobs listing routes', () => {
  it('lists the live jobs at /jobs @S-012', async () => {
    const { cms, find } = fakeCms()
    const route = await jobsListingRoute({ cms, now: NOW, search: '', segments: [] })

    expect(route.kind).toBe('listing')
    if (route.kind !== 'listing') return
    expect(route.path).toBe('/jobs')
    expect(route.view.jobs.map((job) => job.title)).toEqual(['Head Chef'])
    // Newest first, and the live-jobs rule is the theme's: published, not past its expiry.
    expect(find.mock.calls[0]).toMatchObject([
      'jobs',
      { sort: ['-publishedAt', '-id'], where: { and: expect.any(Array) } },
    ])
  })

  it('filters by category on a clean one-level URL @S-015', async () => {
    const { cms, find } = fakeCms()
    const route = await jobsListingRoute({ cms, now: NOW, search: '', segments: ['trades'] })

    expect(route.kind).toBe('listing')
    if (route.kind !== 'listing') return
    expect(route.path).toBe('/jobs/trades')
    expect(route.title).toBe('Trades jobs')
    expect(whereOf(find)).toContain('{"categories":{"in":[2]}}')
  })

  it('filters by location and covers its sub-locations @S-014', async () => {
    const { cms, find } = fakeCms()
    const route = await jobsListingRoute({ cms, now: NOW, search: '', segments: ['efate'] })

    expect(route.kind).toBe('listing')
    if (route.kind !== 'listing') return
    expect(route.title).toBe('Jobs in Efate')
    // Efate (11) and its town Port Vila (12).
    expect(whereOf(find)).toContain('{"location":{"in":[11,12]}}')
  })

  it('combines a location and a category @S-014 @S-015', async () => {
    const { cms, find } = fakeCms()
    const route = await jobsListingRoute({ cms, now: NOW, search: '', segments: ['port-vila', 'hospitality'] })

    expect(route.kind).toBe('listing')
    if (route.kind !== 'listing') return
    expect(route.path).toBe('/jobs/port-vila/hospitality')
    expect(route.title).toBe('Hospitality jobs in Port Vila')
    expect(whereOf(find)).toContain('{"categories":{"in":[1]}}')
    expect(whereOf(find)).toContain('{"location":{"in":[12]}}')
  })

  it('opens a job type page, and a voluntary type page lists voluntary jobs @S-016', async () => {
    const full = fakeCms()
    const fullRoute = await jobsListingRoute({ cms: full.cms, now: NOW, search: '', segments: ['full-time'] })
    expect(fullRoute.kind).toBe('listing')
    expect(whereOf(full.find)).toContain('{"jobType":{"equals":20}}')

    const volunteer = fakeCms()
    const volunteerRoute = await jobsListingRoute({
      cms: volunteer.cms,
      now: NOW,
      search: '',
      segments: ['voluntary'],
    })
    expect(volunteerRoute.kind).toBe('listing')
    expect(whereOf(volunteer.find)).toContain('{"jobType":{"equals":22}}')
    // Picking the voluntary type is the explicit request: the "leave voluntary out" rule is off.
    expect(whereOf(volunteer.find)).not.toContain('not_in')

    // And the main listing leaves voluntary jobs out.
    const main = fakeCms()
    await jobsListingRoute({ cms: main.cms, now: NOW, search: '', segments: [] })
    expect(whereOf(main.find)).toContain('{"jobType":{"not_in":[22]}}')
  })

  it('lists voluntary jobs with the rest when the site turns the separate listing off @S-016', async () => {
    const off = fakeCms()
    const tenantSettings = vi.fn(async () => ({ jobListing: { typesListedSeparately: false }, name: 'Vanuatu Wok', slug: 'vwok' }))
    await jobsListingRoute({ cms: { find: off.find, findAll: off.findAll, tenantSettings } as never, now: NOW, search: '', segments: [] })
    expect(whereOf(off.find)).not.toContain('not_in')

    // A site whose settings are on, or cannot be read, keeps the old site's rule.
    const on = fakeCms()
    await jobsListingRoute({ cms: { find: on.find, findAll: on.findAll, tenantSettings: async () => ({ name: 'Vanuatu Wok', slug: 'vwok' }) } as never, now: NOW, search: '', segments: [] })
    expect(whereOf(on.find)).toContain('{"jobType":{"not_in":[22]}}')
    const down = fakeCms()
    await jobsListingRoute({ cms: { find: down.find, findAll: down.findAll, tenantSettings: async () => Promise.reject(new Error('down')) } as never, now: NOW, search: '', segments: [] })
    expect(whereOf(down.find)).toContain('{"jobType":{"not_in":[22]}}')
  })

  it('never asks the CMS for an expired job @S-021', async () => {
    const { cms, find } = fakeCms()
    await jobsListingRoute({ cms, now: NOW, search: '', segments: [] })

    const where = whereOf(find)
    expect(where).toContain('"status":{"equals":"published"}')
    expect(where).toContain('"expiresAt"')
    expect(where).toContain(NOW.toISOString())
  })

  it('is not found for a slug no taxonomy has, and with no CMS @S-014', async () => {
    const { cms, find } = fakeCms()

    expect((await jobsListingRoute({ cms, now: NOW, search: '', segments: ['nope'] })).kind).toBe('not-found')
    expect(
      (await jobsListingRoute({ cms, now: NOW, search: '', segments: ['nope', 'hospitality'] })).kind,
    ).toBe('not-found')
    // A category is not a location: `/jobs/hospitality/port-vila` names nothing.
    expect(
      (await jobsListingRoute({ cms, now: NOW, search: '', segments: ['hospitality', 'port-vila'] })).kind,
    ).toBe('not-found')
    expect(find).not.toHaveBeenCalled()
    expect((await jobsListingRoute({ cms: null, search: '', segments: [] })).kind).toBe('not-found')
  })

  it('names a section from the tenant taxonomies', () => {
    const facets = {
      categories: categories,
      locations: locations.map(({ id, name, parent, slug }) => ({ id, name, parentID: parent, slug })),
      salaryBands,
      types,
    }
    expect(sectionCopy({}, facets).title).toBe('Jobs in Vanuatu')
    expect(sectionCopy({ type: 'voluntary' }, facets).title).toBe('Voluntary jobs')
  })
})

const render = async (docs: unknown[], search = '', segments: string[] = []): Promise<string> => {
  const { cms } = fakeCms(docs)
  const route = await jobsListingRoute({ cms, now: NOW, search, segments })
  if (route.kind !== 'listing') throw new Error('expected a listing')

  return container.renderToString(JobsListingView, { props: { route } })
}

describe('vwok jobs listing page', () => {
  it('ships no client script but "Recently viewed", and no island @S-012 @S-007', async () => {
    const html = await render([chef])

    expect(html).toContain('Head Chef')
    expect(html).toContain('href="/jobs/head-chef"')
    // No hydration and no bundled script. The one script is "Recently viewed" (S-007), inline: it
    // reads this browser's storage and nothing else. The filter bar is a plain GET form.
    expect(html).not.toContain('astro-island')
    expect(html.match(/<script[^>]+(?:src=|type="module")[^>]*>/g) ?? []).toHaveLength(0)
    expect(html).toContain("localStorage.getItem('lp:viewed-jobs')")
    expect(html).toMatch(/<section[^>]*data-recently-viewed[^>]*hidden/)
    expect(html).toMatch(/<form[^>]+method="get"/)
  })

  it('canonicalises a section and indexes it @S-015', async () => {
    const html = await render([chef], '', ['trades'])

    expect(html).toContain('<h1')
    expect(html).toContain('Trades jobs')
    expect(html).toMatch(/<link rel="canonical" href="[^"]+\/jobs\/trades\/">/)
    expect(html).not.toContain('content="noindex')
  })

  it('answers an empty filter page with copy and keeps it out of the index @S-020', async () => {
    const html = await render([], 'q=zzz')

    expect(html).toContain('No jobs match these filters.')
    expect(html).toMatch(/<meta name="robots" content="noindex/)
  })
})

const KEY = '0x4AAAAAAAAAAAAAAAAAAAAA'

/** The page as the listing route draws it, with the alert form on. */
const renderWithAlerts = async (search: string, segments: string[] = [], turnstileSiteKey: null | string = KEY) => {
  const { cms } = fakeCms()
  const route = await jobsListingRoute({ cms, now: NOW, search, segments })
  if (route.kind !== 'listing') throw new Error('expected a listing')

  return container.renderToString(JobsListingView, { props: { alerts: { turnstileSiteKey: turnstileSiteKey ?? undefined }, route } })
}

describe('"Get these jobs by email" on the listing pages @S-373 @S-085', () => {
  it('draws the alert form on /jobs, posting to the alerts route as a plain form @S-373', async () => {
    const html = await renderWithAlerts('')

    expect(html).toContain('Get these jobs by email')
    expect(html).toMatch(/<form[^>]+action="\/alerts\/subscribe"[^>]+method="post"/)
    expect(html).toMatch(/<input[^>]*name="email"/)
    expect(html).toContain('By subscribing you agree')
    expect(html).toContain('name="alert_website"')
  })

  it('carries the filters the visitor is looking at, so the alert is exactly that search @S-085', async () => {
    const html = await renderWithAlerts('?q=cook&type=full-time', ['hospitality'])

    expect(html).toMatch(/<input type="hidden" name="q" value="cook"/)
    expect(html).toMatch(/<input type="hidden" name="type" value="full-time"/)
    expect(html).toMatch(/<input type="hidden" name="category" value="hospitality"/)
  })

  it('draws it on a section page too @S-373', async () => {
    const html = await renderWithAlerts('', ['hospitality'])

    expect(html).toContain('Get these jobs by email')
    expect(html).toMatch(/<input type="hidden" name="category" value="hospitality"/)
  })

  it('protects it with Turnstile, whose script is inline: adds no bundled script and no island @S-372 @S-373', async () => {
    const html = await renderWithAlerts('')

    expect(html).toContain(`&quot;sitekey&quot;:&quot;${KEY}&quot;`)
    expect(html).toContain('name="cf-turnstile-response"')
    expect(html).toContain('challenges.cloudflare.com/turnstile/v0/api.js?render=explicit')
    // The listing is rendered through the container, which has no bundle: a hoisted script would
    // point at a source path that does not exist in production.
    // Nothing on the page is bundled: "Recently viewed" (S-007) and Turnstile are both inline.
    expect(html.match(/<script[^>]+(?:src=|type="module")[^>]*>/g) ?? []).toHaveLength(0)
    expect(html).not.toContain('astro-island')
    expect(html).not.toContain('Turnstile.astro')
  })

  it('leaves the widget out without a site key, and still posts the form @S-373', async () => {
    const html = await renderWithAlerts('', [], null)

    expect(html).toContain('Get these jobs by email')
    expect(html).not.toContain('cf-turnstile-response')
    expect(html).not.toContain('challenges.cloudflare.com')
  })

  it('stays out of the index when filtered, like the page it is on @S-373', async () => {
    const html = await renderWithAlerts('?q=cook')

    expect(html).toMatch(/<meta name="robots" content="noindex/)
  })
})

const memoryCache = () => {
  const store = new Map<string, Response>()
  return {
    match: async (request: Request) => store.get(request.url)?.clone(),
    put: async (request: Request, response: Response) => {
      store.set(request.url, response.clone())
    },
  }
}

const draw = async (route: Parameters<Parameters<typeof serveJobsListing>[0]['render']>[0]) =>
  new Response(await container.renderToString(JobsListingView, { props: { route } }), {
    headers: { 'content-type': 'text/html' },
  })

describe('vwok listing filters and canonical URLs @S-017 @S-018 @S-024', () => {
  it('draws the salary and date-posted filters in the form, with the chosen values kept @S-017 @S-018', async () => {
    const { cms } = fakeCms()

    const response = await serveJobsListing({
      cms,
      now: NOW,
      render: draw,
      search: '?salary=50000-100000&posted=week',
      segments: [],
    })
    const html = await response.text()

    expect(response.status).toBe(200)
    expect(html).toContain('name="salary"')
    expect(html).toMatch(/<option[^>]*value="50000-100000"[^>]*selected/)
    expect(html).toContain('name="posted"')
    expect(html).toMatch(/<option[^>]*value="week"[^>]*selected/)
    // The filter bar is a plain GET form: no bundled script (the inline "Recently viewed" one is S-007's).
    expect(html.match(/<script[^>]+(?:src=|type="module")[^>]*>/g) ?? []).toHaveLength(0)
  })

  it('asks the CMS for the band and the window, and reads them from the URL @S-017 @S-018', async () => {
    const { cms, find } = fakeCms()

    await serveJobsListing({ cms, now: NOW, render: draw, search: '?salary=50000-100000&posted=today', segments: [] })

    const query = JSON.stringify(find.mock.calls[0])
    expect(query).toContain('"salaryBand":{"equals":30}')
    expect(query).toContain('"publishedAt":{"greater_than_equal":"2026-11-22T00:00:00.000Z"}')
    expect(query).toContain('"publishedAt":{"less_than_equal":"2026-11-23T00:00:00.000Z"}')
  })

  it('moves unknown, unsorted and empty parameters to the canonical URL with a 301, tags kept @S-024', async () => {
    const { cms, find } = fakeCms()
    const run = (search: string, segments: string[] = []) =>
      serveJobsListing({ cms, now: NOW, render: draw, search, segments })

    const junk = await run('?ref=x&q=chef&category=')
    expect(junk.status).toBe(301)
    expect(junk.headers.get('location')).toBe('/jobs?q=chef')

    const unsorted = await run('?posted=week&q=chef&utm_source=news', ['port-vila'])
    expect(unsorted.status).toBe(301)
    expect(unsorted.headers.get('location')).toBe('/jobs/port-vila?q=chef&posted=week&utm_source=news')
    expect(find).not.toHaveBeenCalled()

    // Tracking alone is not junk: the page renders, and the cache will not see the tag.
    expect((await run('?utm_source=news&utm_medium=email')).status).toBe(200)
  })
})

describe('vwok jobs listing edge cache @S-012', () => {
  it('serves the second request from the cache without reading the CMS again', async () => {
    const { cms, find, findAll } = fakeCms()
    const cache = memoryCache()
    const run = () => serveJobsListing({ cache, cms, now: NOW, render: draw, search: '', segments: ['trades'] })

    const first = await run()
    expect(first.status).toBe(200)
    expect(await first.text()).toContain('Trades jobs')
    const reads = find.mock.calls.length + findAll.mock.calls.length

    const second = await run()
    expect(await second.text()).toContain('Trades jobs')
    expect(find.mock.calls.length + findAll.mock.calls.length).toBe(reads)
    // Purgeable by the site's tags (PJ-41).
    expect(first.headers.get('cache-tag')).toContain('site:vwok')
  })

  it('renders again after the CMS bumps the content version, so a write reaches the listing', async () => {
    const { cms, find, findAll } = fakeCms()
    const cache = memoryCache()
    const store = createMemoryContentVersionStore({ vwok: 'v1' })
    const run = () =>
      serveJobsListing({ cache, cms, now: NOW, render: draw, search: '', segments: ['trades'], store })
    const reads = () => find.mock.calls.length + findAll.mock.calls.length

    await run()
    const afterFirst = reads()
    await run()
    expect(reads()).toBe(afterFirst)

    await store.put(contentVersionKey('vwok'), 'v2')
    await run()
    expect(reads()).toBeGreaterThan(afterFirst)
  })

  it('answers 404 for no section and never stores it', async () => {
    const { cms } = fakeCms()
    const cache = memoryCache()

    const response = await serveJobsListing({ cache, cms, now: NOW, render: draw, search: '', segments: ['nope'] })
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect((await serveJobsListing({ cms: null, render: draw, search: '', segments: [] })).status).toBe(404)
  })
})
