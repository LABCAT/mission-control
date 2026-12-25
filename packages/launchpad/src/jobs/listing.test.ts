import { describe, expect, it, vi } from 'vitest'

import {
  jobFilterDefinitions,
  jobFilterControls,
  jobListingRoute,
  listingCache,
  listingRedirect,
  jobListingCacheTags,
  jobListingView,
  listingHref,
  listingWhere,
  loadJobListing,
  locationDescendantIDs,
  readListingQuery,
  resolveFilterPath,
  type LoadJobListingOptions,
  serveJobListing,
  toJobSummary,
  JOB_LISTING_HTML_TTL_SECONDS,
  FEATURED_BLOCK_LIMIT,
  FEATURED_CANDIDATE_PAGE_SIZE,
  FEATURED_CANDIDATE_PAGES,
  JOB_LISTING_PAGE_SIZE,
  type ListingFacets,
  type ListingJob,
} from './listing'
import { createMemoryContentVersionStore } from '@mission-control/content-cache'

import { purgeTags, type CacheLike } from '../cms/cache'
import type { CmsList } from '../cms/types'
import type { SiteTenant } from '../tenant/types'

const NOW = new Date('2026-06-01T00:00:00Z')

const tenant: SiteTenant = {
  currency: 'VUV',
  currencyMinorUnits: 0,
  defaultLocale: 'en',
  name: 'Vanuatu Wok',
  slug: 'vwok',
  timezone: 'Pacific/Efate',
}

const facets: ListingFacets = {
  categories: [
    { id: 1, name: 'Hospitality', slug: 'hospitality' },
    { id: 2, name: 'Trades', slug: 'trades' },
  ],
  locations: [
    { id: 10, name: 'Vanuatu', parentID: null, slug: 'vanuatu' },
    { id: 11, name: 'Efate', parentID: 10, slug: 'efate' },
    { id: 12, name: 'Port Vila', parentID: 11, slug: 'port-vila' },
    { id: 13, name: 'Malampa', parentID: null, slug: 'malampa' },
  ],
  salaryBands: [
    { id: 30, name: 'Under 50,000 vatu', slug: 'under-50000' },
    { id: 31, name: '50,000 to 100,000 vatu', slug: '50000-100000' },
  ],
  types: [
    { id: 20, isVolunteer: false, name: 'Full time', slug: 'full-time' },
    { id: 22, isVolunteer: true, name: 'Voluntary', slug: 'voluntary' },
  ],
}

const job = (overrides: Partial<ListingJob> = {}): ListingJob => ({
  companyName: 'Vanuatu Wok',
  expiresAt: '2026-12-01T00:00:00Z',
  id: 101,
  jobType: { id: 20, isVolunteer: false, name: 'Full time', slug: 'full-time' },
  location: { id: 12, name: 'Port Vila', slug: 'port-vila' },
  organisation: { id: 201, name: 'Vanuatu Wok', slug: 'vanuatu-wok' },
  slug: 'head-chef',
  title: 'Head Chef',
  ...overrides,
})

const definitions = jobFilterDefinitions(facets)

const listOf = (docs: Partial<ListingJob>[], overrides: Partial<CmsList<never>> = {}): CmsList<never> => {
  const totalDocs = overrides.totalDocs ?? docs.length
  const limit = overrides.limit ?? JOB_LISTING_PAGE_SIZE
  const page = overrides.page ?? 1

  return {
    docs: docs as never[],
    hasNextPage: false,
    hasPrevPage: false,
    limit,
    page,
    totalDocs,
    totalPages: Math.max(1, Math.ceil(totalDocs / limit)),
    ...overrides,
  }
}

type ListingCms = LoadJobListingOptions['cms']

/** The list's own jobs query: the featured block (S-012) is asked first, with a smaller limit. */
const listCall = (find: { mock: { calls: unknown[][] } }): [string, any] =>
  find.mock.calls.find(([, options]) => (options as { limit?: number }).limit === 20) as [string, any]

/**
 * A CMS client that answers the three taxonomy reads and the jobs query from `answer`. The
 * generic `CmsClient` is narrowed to the two reads the listing makes; the cast is the seam
 * between the real client's generics and a hand-written fake.
 */
const fakeCms = (answer: (options: { page: number }) => CmsList<never>) => {
  const findAll = vi.fn(async (collection: string, _options: { locale?: string; sort?: string }) => {
    if (collection === 'job-categories') return facets.categories
    if (collection === 'job-types') return facets.types
    if (collection === 'locations') return facets.locations
    if (collection === 'salary-bands') return facets.salaryBands
    return []
  })
  const find = vi.fn(async (_collection: string, options: { page: number }) => answer(options))

  return { cms: { findAll, find } as unknown as ListingCms, findAll, find }
}

describe('locationDescendantIDs', () => {
  it('covers the whole subtree, so an island lists its towns', () => {
    expect(locationDescendantIDs(facets.locations, 'efate')).toEqual([11, 12])
    expect(locationDescendantIDs(facets.locations, 'vanuatu')).toEqual([10, 11, 12])
  })

  it('is just the town for a leaf, and empty for a slug the tenant does not have', () => {
    expect(locationDescendantIDs(facets.locations, 'port-vila')).toEqual([12])
    expect(locationDescendantIDs(facets.locations, 'atlantis')).toEqual([])
  })

  it('does not loop on a parent cycle', () => {
    const looped: ListingFacets['locations'] = [
      { id: 1, name: 'A', parentID: 2, slug: 'a' },
      { id: 2, name: 'B', parentID: 1, slug: 'b' },
    ]

    expect(locationDescendantIDs(looped, 'a')).toEqual([1, 2])
  })
})

const baseWhere = (filters: Record<string, string>) =>
  JSON.stringify(listingWhere({ facets, filters, now: NOW }))

describe('listingWhere', () => {
  it('asks for live jobs only: published, and not past an expiry that exists', () => {
    const where = listingWhere({ facets, filters: {}, now: NOW })

    expect(where.and).toEqual(
      expect.arrayContaining([
        { status: { equals: 'published' } },
        {
          or: [
            { expiresAt: { greater_than: NOW.toISOString() } },
            { expiresAt: { exists: false } },
          ],
        },
      ]),
    )
  })

  it('searches the job title, company name and description for a keyword @S-013', () => {
    const where = listingWhere({ facets, filters: { q: '  chef ' }, now: NOW })

    expect(where.and).toContainEqual({
      or: [{ companyName: { like: 'chef' } }, { title: { like: 'chef' } }, { descriptionText: { like: 'chef' } }],
    })
  })

  it('also matches a location named by the keyword, with its sub-locations @S-013', () => {
    const keywordOr = (q: string) =>
      listingWhere({ facets, filters: { q }, now: NOW }).and?.find((clause) => 'or' in clause && Array.isArray(clause.or) && clause.or.length > 3)

    expect(keywordOr('EFATE')).toEqual({
      or: [
        { companyName: { like: 'EFATE' } },
        { title: { like: 'EFATE' } },
        { descriptionText: { like: 'EFATE' } },
        { location: { in: [11, 12] } },
      ],
    })
    // Every word must be in the name; a keyword that names no place adds no location clause.
    expect(keywordOr('port vila')).toMatchObject({ or: expect.arrayContaining([{ location: { in: [12] } }]) })
    expect(keywordOr('port chef')).toBeUndefined()
  })

  it('matches a category, a type or a location by the slug the URL carried', () => {
    expect(baseWhere({ category: 'trades' })).toContain('"categories":{"in":[2]}')
    expect(baseWhere({ type: 'voluntary' })).toContain('"jobType":{"equals":22}')
    expect(baseWhere({ location: 'efate' })).toContain('"location":{"in":[11,12]}')
  })

  it('keeps only the jobs in a salary band, by the slug the URL carried @S-017', () => {
    expect(baseWhere({ salary: '50000-100000' })).toContain('"salaryBand":{"equals":31}')
    // A band the tenant does not have filters nothing, like every other unknown slug.
    expect(baseWhere({ salary: 'nope' })).toBe(baseWhere({}))
  })

  it('keeps only the jobs published inside the chosen window @S-018', () => {
    const since = (filters: Record<string, string>) =>
      listingWhere({ facets, filters, now: NOW }).and?.find((clause) => JSON.stringify(clause).includes('publishedAt'))

    expect(since({ posted: 'today' })).toEqual({
      and: [
        { publishedAt: { greater_than_equal: '2026-05-31T00:00:00.000Z' } },
        { publishedAt: { less_than_equal: '2026-06-01T00:00:00.000Z' } },
      ],
    })
    expect(since({ posted: 'week' })).toEqual({
      and: [
        { publishedAt: { greater_than_equal: '2026-05-25T00:00:00.000Z' } },
        { publishedAt: { less_than_equal: '2026-06-01T00:00:00.000Z' } },
      ],
    })
    expect(since({ posted: 'month' })).toEqual({
      and: [
        { publishedAt: { greater_than_equal: '2026-05-02T00:00:00.000Z' } },
        { publishedAt: { less_than_equal: '2026-06-01T00:00:00.000Z' } },
      ],
    })
    expect(since({})).toBeUndefined()
    // Not a window: no filter, and no way to reach `Object.prototype` through the value.
    expect(since({ posted: 'year' })).toBeUndefined()
    expect(since({ posted: 'constructor' })).toBeUndefined()
  })

  it('ignores a filter value the tenant does not have', () => {
    const plain = baseWhere({})
    expect(baseWhere({ category: 'nope' })).toBe(plain)
    expect(baseWhere({ type: 'nope' })).toBe(plain)
    expect(baseWhere({ location: 'nope' })).toBe(plain)
  })

  it('keeps voluntary jobs out by default, without dropping jobs that have no type at all', () => {
    expect(baseWhere({})).toContain('"jobType":{"not_in":[22]}')
    expect(baseWhere({})).toContain('"jobType":{"exists":false}')
  })

  it('lists voluntary jobs with the rest when the tenant turns the separate listing off @S-016', () => {
    const where = JSON.stringify(listingWhere({ facets, filters: {}, now: NOW, typesListedSeparately: false }))

    expect(where).not.toContain('not_in')
    expect(JSON.stringify(listingWhere({ facets, filters: {}, now: NOW, typesListedSeparately: true }))).toContain('"jobType":{"not_in":[22]}')
  })

  it('includes voluntary jobs when the filter asks, or when a voluntary type is chosen', () => {
    expect(baseWhere({ voluntary: '1' })).not.toContain('not_in')
    expect(baseWhere({ type: 'voluntary' })).not.toContain('not_in')
  })
})

describe('toJobSummary', () => {
  it('maps a populated document, and leaves out what the job does not have', () => {
    const summary = toJobSummary(job({ displayedSalary: ' Vt 150,000 a month ' }))

    expect(summary).toEqual({
      closes: '2026-12-01T00:00:00Z',
      displayedSalary: 'Vt 150,000 a month',
      jobType: 'Full time',
      location: 'Port Vila',
      organisation: { name: 'Vanuatu Wok', url: '/organisations/vanuatu-wok' },
      title: 'Head Chef',
      url: '/jobs/head-chef',
    })
  })

  it('marks a voluntary job, and omits empty optional fields entirely', () => {
    const summary = toJobSummary(
      job({
        companyName: null,
        expiresAt: null,
        jobType: { id: 22, isVolunteer: true, name: 'Voluntary', slug: 'voluntary' },
        location: null,
      }),
    )

    expect(summary).toMatchObject({ isVolunteer: true, jobType: 'Voluntary' })
    expect(summary).not.toHaveProperty('closes')
    expect(summary).not.toHaveProperty('location')
    expect(summary).not.toHaveProperty('displayedSalary')
  })

  it('falls back to the company name when the organisation is not populated, with no org link', () => {
    const summary = toJobSummary(job({ companyName: 'Blue Lagoon Tours', organisation: 201 }))

    expect(summary?.organisation).toEqual({ name: 'Blue Lagoon Tours' })
  })

  it('refuses a job the page could not render: no slug, no title, no attribution', () => {
    expect(toJobSummary(job({ slug: null }))).toBeNull()
    expect(toJobSummary(job({ title: '  ' }))).toBeNull()
    expect(toJobSummary(job({ companyName: null, organisation: null }))).toBeNull()
  })

  it('lets the site app decide the URLs, for the hub linking to the tenant site', () => {
    const summary = toJobSummary(job(), {
      job: (row) => `https://vanuatuwok.vu/jobs/${row.slug}/`,
      organisation: (org) => `https://vanuatuwok.vu/organisations/${org.slug}/`,
    })

    expect(summary?.url).toBe('https://vanuatuwok.vu/jobs/head-chef/')
    expect(summary?.organisation.url).toBe('https://vanuatuwok.vu/organisations/vanuatu-wok/')
  })
})

describe('jobListingRoute', () => {
  it('maps the listing and its sections to a base path and a locked filter', () => {
    expect(jobListingRoute('/jobs')).toEqual({ basePath: '/jobs', locked: {} })
    expect(jobListingRoute('/jobs/')).toEqual({ basePath: '/jobs', locked: {} })
    expect(jobListingRoute('/jobs/category/hospitality')).toEqual({
      basePath: '/jobs/category/hospitality',
      locked: { category: 'hospitality' },
    })
    expect(jobListingRoute('/jobs/type/full-time/')).toEqual({
      basePath: '/jobs/type/full-time',
      locked: { type: 'full-time' },
    })
  })

  it('decodes a slug, so a section with a non-ASCII slug resolves', () => {
    expect(jobListingRoute('/jobs/category/caf%C3%A9')).toEqual({
      basePath: '/jobs/category/caf%C3%A9',
      locked: { category: 'café' },
    })
  })

  it('is null for anything that is not a listing path, including a malformed escape', () => {
    expect(jobListingRoute('/')).toBeNull()
    expect(jobListingRoute('/jobs/head-chef')).toBeNull()
    expect(jobListingRoute('/jobs/category')).toBeNull()
    expect(jobListingRoute('/jobs/category/a/b')).toBeNull()
    expect(jobListingRoute('/organisations')).toBeNull()
    expect(jobListingRoute('/jobs/category/%E0%A4%A')).toBeNull()
    expect(jobListingRoute('/jobs/category/')).toBeNull()
  })
})

const hrefFor = (filters: Record<string, string>, page: number, lockedKeys: string[] = []) =>
  listingHref({ basePath: '/jobs', definitions, filters, lockedKeys, page })

describe('listingHref', () => {
  it('is the bare path for page 1 with no filters, so one listing has one URL', () => {
    expect(hrefFor({}, 1)).toBe('/jobs')
  })

  it('keeps the filters in the order the form shows them, with the page number last', () => {
    expect(hrefFor({ location: 'port-vila', page: '2', q: 'chef', category: 'hospitality' }, 2)).toBe(
      '/jobs?q=chef&category=hospitality&location=port-vila&page=2',
    )
  })

  it('never repeats a filter the route already fixes', () => {
    expect(hrefFor({ category: 'trades', page: '1' }, 2, ['category'])).toBe('/jobs?page=2')
  })

  it('drops a filter value that is not allowed rather than passing it on', () => {
    expect(hrefFor({ category: 'ceo' }, 1)).toBe('/jobs')
  })
})

const emptyView = (total: number, page = 1) =>
  jobListingView({
    basePath: '/jobs',
    definitions,
    facets,
    filters: {},
    jobs: [],
    page,
    pageSize: 20,
    total,
  })

describe('jobListingView', () => {
  it('summarises a page with an en dash and clamps an impossible page number', () => {
    expect(emptyView(137, 2).summary).toBe('Showing 21–40 of 137 jobs')
    expect(emptyView(137, 99).page).toBe(7)
    expect(emptyView(137, 0).page).toBe(1)
    expect(emptyView(0).summary).toBe('No jobs found')
  })

  it('renders twenty jobs a page, and one page for an empty listing', () => {
    expect(JOB_LISTING_PAGE_SIZE).toBe(20)
    expect(emptyView(0).totalPages).toBe(1)
    expect(emptyView(41).totalPages).toBe(3)
  })

  it('only counts query-string filters as active, not the section in the path', () => {
    const section = jobListingView({
      basePath: '/jobs/category/trades',
      definitions,
      facets,
      filters: { category: 'trades' },
      jobs: [],
      lockedKeys: ['category'],
      page: 1,
      total: 0,
    })

    expect(section.hasActiveFilters).toBe(false)
    expect(section.formAction).toBe('/jobs')
  })

})

describe('jobFilterControls', () => {
  it('shows one control per filter the listing owns, in order, with the tenant taxonomy as options', () => {
    const controls = jobFilterControls(facets)

    expect(controls.map((control) => control.name)).toEqual([
      'q',
      'category',
      'type',
      'location',
      'salary',
      'posted',
      'voluntary',
    ])
    expect(controls.map((control) => control.type)).toEqual([
      'search',
      'select',
      'select',
      'select',
      'select',
      'select',
      'checkbox',
    ])

    const category = controls[1]
    expect(category.type === 'select' && category.options).toEqual([
      { label: 'Hospitality', value: 'hospitality' },
      { label: 'Trades', value: 'trades' },
    ])
    // Voluntary is off unless ticked, so the box sends `1` and nothing when unticked.
    expect(controls[6]).toMatchObject({ name: 'voluntary', type: 'checkbox', value: '1' })
  })

  it('offers the tenant\'s salary bands and the three date windows @S-017 @S-018', () => {
    const [salary, posted] = jobFilterControls(facets).slice(4, 6)

    expect(salary?.type === 'select' && salary.options).toEqual([
      { label: 'Under 50,000 vatu', value: 'under-50000' },
      { label: '50,000 to 100,000 vatu', value: '50000-100000' },
    ])
    expect(posted?.type === 'select' && posted.options.map((option) => option.value)).toEqual(['today', 'week', 'month'])
  })

  it('draws no salary control for a tenant with no salary bands @S-017', () => {
    const names = jobFilterControls({ ...facets, salaryBands: [] }).map((control) => control.name)

    expect(names).not.toContain('salary')
    expect(names).toContain('posted')
  })

  it('shows every type, including the voluntary one, so a section is reachable from the form', () => {
    const types = jobFilterControls(facets)[2]
    expect(types.type === 'select' && types.options.map((option) => option.value)).toContain('voluntary')
  })
})

const keyFor = (search: string, basePath = '/jobs', site = 'vwok', lockedKeys: string[] = []) =>
  listingCache({ basePath, lockedKeys, search, site })

describe('listingRedirect @S-024', () => {
  const redirect = (search: string, basePath = '/jobs', lockedKeys: string[] = []) =>
    listingRedirect({ basePath, lockedKeys, search })

  it('leaves a canonical URL alone', () => {
    expect(redirect('')).toBeNull()
    expect(redirect('?')).toBeNull()
    expect(redirect('?q=chef')).toBeNull()
    expect(redirect('?q=chef&category=trades&posted=week&voluntary=1&page=2')).toBeNull()
    expect(redirect('?q=head+chef')).toBeNull()
  })

  it('sends a parameter the listing does not own to the canonical URL', () => {
    expect(redirect('?foo=1')).toBe('/jobs')
    expect(redirect('?q=chef&foo=1&bar')).toBe('/jobs?q=chef')
  })

  it('sends unsorted filters to the form order', () => {
    expect(redirect('?location=port-vila&q=chef')).toBe('/jobs?q=chef&location=port-vila')
    expect(redirect('?page=2&q=chef')).toBe('/jobs?q=chef&page=2')
  })

  it('sends empty, repeated, malformed and out-of-range values to the clean form', () => {
    expect(redirect('?q=&category=')).toBe('/jobs')
    expect(redirect('?q=a&q=b')).toBe('/jobs?q=a')
    expect(redirect('?page=1')).toBe('/jobs')
    expect(redirect('?page=abc')).toBe('/jobs')
    expect(redirect('?page=9999')).toBe('/jobs?page=500')
    expect(redirect('?voluntary=0')).toBe('/jobs')
    expect(redirect('?posted=year&salary=a%20b')).toBe('/jobs')
    expect(redirect('?q=head%20chef')).toBe('/jobs?q=head+chef')
  })

  it('keeps a well-formed slug the tenant lacks, so a redirect never outlives the taxonomy', () => {
    expect(redirect('?category=not-yet')).toBeNull()
  })

  it('redirects a malformed value and an unknown parameter, but not a well-formed slug the tenant lacks @S-241', () => {
    expect(redirect('?type=a%20b!&junk=1&utm_source=chatgpt.com')).toBe('/jobs?utm_source=chatgpt.com')
    expect(redirect('?type=asdf123&utm_source=chatgpt.com')).toBeNull()
  })

  it('keeps tracking parameters, after the canonical query, and never redirects for them alone', () => {
    expect(redirect('?utm_source=newsletter&utm_medium=email')).toBeNull()
    expect(redirect('?q=chef&gclid=abc&fbclid=def')).toBeNull()
    expect(redirect('?utm_source=news&foo=1&q=chef')).toBe('/jobs?q=chef&utm_source=news')
    expect(redirect('?foo=1&utm_campaign=x', '/jobs/trades')).toBe('/jobs/trades?utm_campaign=x')
  })

  it('treats a filter the path already fixes as a copy of the path', () => {
    expect(redirect('?category=trades', '/jobs/trades', ['category'])).toBe('/jobs/trades')
    expect(redirect('?category=trades&q=chef', '/jobs/trades', ['category'])).toBe('/jobs/trades?q=chef')
    expect(redirect('?q=chef', '/jobs/trades', ['category'])).toBeNull()
  })

  it('always lands on a URL that is itself canonical, so it cannot redirect in a loop', () => {
    const urls = [
      '?q=%20chef%20&category=trades&page=0&x=y',
      `?q=${'a'.repeat(99)}%20b`,
      '?q=%E0%A4%A&page=2&page=3',
      '?q=a+b&q=c&utm_x=1&page=01',
      '?salary=&posted=month&voluntary=1&location=efate&type=full-time&category=hospitality&page=4',
    ]

    for (const search of urls) {
      const target = redirect(search)
      if (!target) continue
      const [path, query = ''] = target.split('?')
      expect(path).toBe('/jobs')
      expect(redirect(`?${query}`)).toBeNull()
    }
  })

  it('reads the same URL from a URLSearchParams and from a string', () => {
    expect(listingRedirect({ basePath: '/jobs', search: new URLSearchParams('foo=1&q=chef') })).toBe('/jobs?q=chef')
    expect(listingRedirect({ basePath: '/jobs', search: null })).toBeNull()
  })
})

describe('listingCache', () => {

  it('caches the HTML for five minutes under a site-scoped key and purge tags', () => {
    const cache = keyFor('')

    expect(cache.ttl).toBe(JOB_LISTING_HTML_TTL_SECONDS)
    expect(cache.ttl).toBe(300)
    expect(cache.key).toBe('vwok:html:0:/jobs')
    expect(cache.tags).toEqual(['site:vwok', 'site:vwok:jobs'])
  })

  it('gives each filter set and each site its own entry', () => {
    expect(keyFor('?q=chef').key).toBe('vwok:html:0:/jobs?q=chef')
    expect(keyFor('?category=trades&location=port-vila').key).toBe(
      'vwok:html:0:/jobs?category=trades&location=port-vila',
    )
    expect(keyFor('?q=chef', '/jobs', 'hub').key).toBe('hub:html:0:/jobs?q=chef')
  })

  it('keeps the URL canonical, so one listing has one entry', () => {
    // Parameter order, `?page=1` and a dropped parameter all describe the same page.
    expect(keyFor('?location=port-vila&q=chef').key).toBe('vwok:html:0:/jobs?q=chef&location=port-vila')
    expect(keyFor('?page=1')).toEqual(keyFor(''))
    expect(keyFor('?utm_source=newsletter').key).toBe('vwok:html:0:/jobs')
    expect(keyFor('?q=chef&utm_source=newsletter').key).toBe('vwok:html:0:/jobs?q=chef')
  })

  it('does not repeat a filter the path already fixed, so a section has one entry', () => {
    expect(keyFor('?category=trades', '/jobs/category/trades', 'vwok', ['category']).key).toBe(
      'vwok:html:0:/jobs/category/trades',
    )
    // The path wins over the query, so a stale `?category=` cannot make the section a second entry.
    expect(keyFor('?category=hospitality', '/jobs/category/trades', 'vwok', ['category']).key).toBe(
      'vwok:html:0:/jobs/category/trades',
    )
    // The section's own pages stay distinct.
    expect(keyFor('?page=2', '/jobs/category/trades', 'vwok', ['category']).key).toBe(
      'vwok:html:0:/jobs/category/trades?page=2',
    )
  })

  it('carries the page number, so page 2 is not served page 1', () => {
    expect(keyFor('?page=2').key).toBe('vwok:html:0:/jobs?page=2')
    expect(keyFor('?q=chef&page=2').key).toBe('vwok:html:0:/jobs?q=chef&page=2')
  })

  it('drops a value that could not be a filter, so the cache cannot be filled with junk', () => {
    // A long keyword is cut, not dropped: dropping it would key the search as the bare listing.
    expect(keyFor('?q=' + 'x'.repeat(500)).key).toBe(`vwok:html:0:/jobs?q=${'x'.repeat(100)}`)
    expect(keyFor('?category=%3Cscript%3E').key).toBe('vwok:html:0:/jobs')
    expect(keyFor('?page=abc').key).toBe('vwok:html:0:/jobs')
    // Past the last real page every number is the same listing, so it is one entry, not a million.
    expect(keyFor('?page=999999999').key).toBe('vwok:html:0:/jobs?page=500')
    expect(keyFor('?voluntary=yes').key).toBe('vwok:html:0:/jobs')
  })

  it('is the same for the same request and scoped per tenant', () => {
    expect(keyFor('?q=chef')).toEqual(keyFor('?q=chef'))
    expect(jobListingCacheTags('vwok')).toEqual(['site:vwok', 'site:vwok:jobs'])
  })
})

/**
 * A tiny evaluator for the `where` clauses the listing builds, so the test checks which jobs a
 * combined query keeps rather than the shape of the query. It knows exactly the operators the
 * listing uses and throws on any other, so a new operator cannot slip past unchecked.
 */
type Row = Record<string, unknown>
const matches = (row: Row, where: unknown): boolean => {
  const clause = where as Record<string, any>
  return Object.entries(clause).every(([key, condition]) => {
    if (key === 'and') return (condition as unknown[]).every((part) => matches(row, part))
    if (key === 'or') return (condition as unknown[]).some((part) => matches(row, part))

    const value = row[key]
    return Object.entries(condition as Record<string, any>).every(([operator, operand]) => {
      const many = Array.isArray(value) ? value : [value]
      switch (operator) {
        case 'equals':
          return value === operand
        case 'in':
          return many.some((item) => (operand as unknown[]).includes(item))
        case 'not_in':
          return !many.some((item) => (operand as unknown[]).includes(item))
        case 'like':
          return typeof value === 'string' && value.toLowerCase().includes(String(operand).toLowerCase())
        case 'exists':
          return (value !== undefined && value !== null) === operand
        case 'greater_than':
          return String(value) > String(operand)
        case 'greater_than_equal':
          return String(value) >= String(operand)
        case 'less_than_equal':
          return String(value) <= String(operand)
        default:
          throw new Error(`the test does not know the operator ${operator}`)
      }
    })
  })
}

describe('combined filters @S-019', () => {
  // Every job matches all but (at most) one filter, so a query that ORed the filters, or dropped
  // one, would keep a job it should not.
  const base = {
    categories: [1],
    companyName: 'Island Bistro',
    descriptionText: 'Lead the kitchen',
    expiresAt: '2026-12-01T00:00:00.000Z',
    jobType: 20,
    location: 12,
    publishedAt: '2026-05-30T00:00:00.000Z',
    salaryBand: 31,
    status: 'published',
    title: 'Head Chef',
  }
  const rows: Record<string, Row> = {
    all: { ...base, id: 1 },
    wrongKeyword: { ...base, id: 2, title: 'Receptionist', descriptionText: 'Front desk' },
    wrongCategory: { ...base, id: 3, categories: [2] },
    wrongType: { ...base, id: 4, jobType: 21 },
    wrongLocation: { ...base, id: 5, location: 13 },
    wrongSalary: { ...base, id: 6, salaryBand: 30 },
    tooOld: { ...base, id: 7, publishedAt: '2026-04-01T00:00:00.000Z' },
    expired: { ...base, id: 8, expiresAt: '2026-05-01T00:00:00.000Z' },
  }
  const all = {
    category: 'hospitality',
    location: 'efate',
    posted: 'week',
    q: 'chef',
    salary: '50000-100000',
    type: 'full-time',
  }
  const keptBy = (filters: Record<string, string>) =>
    Object.entries(rows)
      .filter(([, row]) => matches(row, listingWhere({ facets, filters, now: NOW })))
      .map(([name]) => name)

  it('keeps only the job that matches keyword, category, type, location, salary and date together', () => {
    expect(keptBy(all)).toEqual(['all'])
  })

  it('keeps one job back per filter, so no filter is ORed or ignored', () => {
    expect(keptBy({ ...all, q: '' })).toEqual(['all', 'wrongKeyword'])
    expect(keptBy({ ...all, category: '' })).toEqual(['all', 'wrongCategory'])
    expect(keptBy({ ...all, type: '' })).toEqual(['all', 'wrongType'])
    expect(keptBy({ ...all, location: '' })).toEqual(['all', 'wrongLocation'])
    expect(keptBy({ ...all, salary: '' })).toEqual(['all', 'wrongSalary'])
    expect(keptBy({ ...all, posted: '' })).toEqual(['all', 'tooOld'])
  })

  it('never lists an expired job, however the other filters combine', () => {
    expect(keptBy({})).not.toContain('expired')
    expect(keptBy(all)).not.toContain('expired')
  })

  it('round-trips the whole filter set through the URL', () => {
    const href = listingHref({ basePath: '/jobs', definitions, filters: all, page: 1 })

    expect(href).toBe('/jobs?q=chef&category=hospitality&type=full-time&location=efate&salary=50000-100000&posted=week')
    expect(readListingQuery(href.split('?')[1] ?? '')).toEqual({ filters: all, page: 1 })
    // The canonical form is stable, so a shared link is never redirected.
    expect(listingRedirect({ basePath: '/jobs', search: href.split('?')[1] ?? '' })).toBeNull()
  })

  it('shows every active filter and gives a link that removes just that one', () => {
    const view = jobListingView({ basePath: '/jobs', definitions, facets, filters: all, jobs: [], page: 1, total: 0 })
    expect(view.hasActiveFilters).toBe(true)

    const controls = jobFilterControls(facets)
    for (const name of Object.keys(all)) {
      expect(controls.map((control) => control.name), name).toContain(name)

      const { [name]: _removed, ...rest } = all as Record<string, string>
      const without = listingHref({ basePath: '/jobs', definitions, filters: rest, page: 1 })
      expect(without).not.toContain(`${name}=`)
      expect(readListingQuery(without.split('?')[1] ?? '').filters).toEqual(rest)
    }
  })

  it('applies the same filters through the loader, so the page and the URL agree', async () => {
    const { cms, find, findAll } = fakeCms(() => listOf([job()]))
    // The CMS names a location's parent `parent`; the shared fake answers with the mapped `parentID`.
    const answerLocations = findAll.getMockImplementation()!
    findAll.mockImplementation(async (collection, options) =>
      collection === 'locations'
        ? (facets.locations.map(({ parentID, ...rest }) => ({ ...rest, parent: parentID })) as never)
        : answerLocations(collection, options),
    )
    const search = 'q=chef&category=hospitality&type=full-time&location=efate&salary=50000-100000&posted=week'

    const result = await loadJobListing({ cms, now: NOW, search, tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.filters).toEqual(all)
    expect(result.view.inexact).toBe(false)
    const [, query] = listCall(find)
    expect(matches(rows.all as Row, query.where)).toBe(true)
    expect(matches(rows.wrongSalary as Row, query.where)).toBe(false)
  })
})

describe('loadJobListing', () => {
  it('loads the taxonomies, the filters and one page of jobs', async () => {
    const { cms, find } = fakeCms(() => listOf([job(), job({ id: 102, slug: 'clerk', title: 'Clerk' })]))

    const result = await loadJobListing({ cms, now: NOW, search: 'q=chef&page=1', tenant })

    expect(result.found).toBe(true)
    if (!result.found) throw new Error('expected a view')
    expect(result.view.jobs).toHaveLength(2)
    expect(result.view.filters).toEqual({ q: 'chef' })
    expect(result.view.pageSize).toBe(20)

    // The query carries the live-jobs rule and the keyword, and asks for the page limit.
    const [, query] = listCall(find) as [string, { depth: number; limit: number; where: unknown }]
    expect(query.limit).toBe(20)
    expect(query.depth).toBe(2)
    expect(JSON.stringify(query.where)).toContain('"title":{"like":"chef"}')
  })

  it('drops a query-string value the tenant does not have', async () => {
    const { cms } = fakeCms(() => listOf([]))

    const result = await loadJobListing({ cms, now: NOW, search: 'category=injected', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.filters).toEqual({})
  })

  it('is not found for a section slug the tenant does not have', async () => {
    const { cms, find } = fakeCms(() => listOf([]))

    await expect(
      loadJobListing({
        basePath: '/jobs/category/nope',
        cms,
        locked: { category: 'nope' },
        now: NOW,
        search: '',
        tenant,
      }),
    ).resolves.toEqual({ found: false, reason: 'unknown-category' })

    expect(find).not.toHaveBeenCalled()
  })

  it('serves the last page when the URL asks for one past the end', async () => {
    const { cms, find } = fakeCms((options: { page: number }) =>
      options.page === 99
        ? listOf([], { limit: 20, page: 99, totalDocs: 25 })
        : listOf([job()], { limit: 20, page: 2, totalDocs: 25 }),
    )

    const result = await loadJobListing({ cms, now: NOW, search: 'page=99', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.page).toBe(2)
    expect(find).toHaveBeenLastCalledWith('jobs', expect.objectContaining({ page: 2 }))
  })

  it('applies a long keyword instead of silently showing everything, as the cache key assumes', async () => {
    // The regression: the key cut the keyword to 100 characters while the loader kept all 500, so
    // a search was cached under the bare listing's key and every visitor got its results.
    const { cms, find } = fakeCms(() => listOf([]))
    const keyword = 'x'.repeat(500)

    const result = await loadJobListing({ cms, now: NOW, search: `q=${keyword}`, tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.filters.q).toHaveLength(100)
    const [, query] = listCall(find) as [string, { where: unknown }]
    expect(JSON.stringify(query.where)).toContain(`"like":"${'x'.repeat(100)}"`)
  })

  it('serves the page the cache key names, so a stored page is never the HTML of another', async () => {
    // Either side clamping differently would store one page under another page's key.
    const { cms, find } = fakeCms(() => listOf([job()], { limit: 20, page: 1, totalDocs: 5000 }))

    await loadJobListing({ cms, now: NOW, search: '?page=999999999', tenant })

    expect(find).toHaveBeenLastCalledWith('jobs', expect.objectContaining({ page: 500 }))
  })

  it('agrees with the cache key for the same URL, which is what keeps a hit correct', async () => {
    const searches = ['', '?q=chef', '?q=' + 'y'.repeat(400), '?page=7', '?page=999999', '?category=trades&page=3']

    for (const search of searches) {
      const cache = listingCache({ basePath: '/jobs', search, site: 'vwok' })
      const { cms, find } = fakeCms(() => listOf([job()], { limit: 20, page: 1, totalDocs: 5000 }))

      const result = await loadJobListing({ cms, now: NOW, search, tenant })
      if (!result.found) throw new Error('expected a view')

      const [, query] = listCall(find) as [string, { page: number }]
      const keyPage = cache.key.includes('page=') ? Number(cache.key.split('page=')[1]) : 1

      // The key's page is the page queried, unless the CMS answered a different one because the
      // listing is shorter; here it holds 5,000 jobs, so the clamp is all that applies.
      expect(keyPage).toBe(Math.min(query.page, 500))
      // The key's filters are the filters the view carries.
      const keyQuery = new URLSearchParams(cache.key.includes('?') ? cache.key.slice(cache.key.indexOf('?')) : '')
      for (const [name, value] of keyQuery) {
        if (name === 'page') continue
        expect(result.view.filters[name]).toBe(value)
      }
    }
  })

  it('asks for every read in the tenant locale, so labels and titles are in its language', async () => {
    // `title` and taxonomy `name` are localized fields. Omitting `locale` gives Payload's default,
    // so a French site would show English labels and English job titles.
    const { cms, findAll, find } = fakeCms(() => listOf([job()]))
    const french: SiteTenant = { ...tenant, defaultLocale: 'fr' }

    const result = await loadJobListing({ cms, now: NOW, search: '?q=chef', tenant: french })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.locale).toBe('fr')
    for (const call of findAll.mock.calls) {
      expect(call[1]).toMatchObject({ locale: 'fr' })
    }
    expect(find.mock.calls[0]![1]).toMatchObject({ locale: 'fr' })
  })

  it('falls back to the tenant default when no locale is set, never to undefined', async () => {
    const { cms, findAll, find } = fakeCms(() => listOf([job()]))
    const plain: SiteTenant = { ...tenant, defaultLocale: null }

    await loadJobListing({ cms, now: NOW, search: '', tenant: plain })

    expect(findAll.mock.calls[0]![1]).toMatchObject({ locale: 'en' })
    expect(find.mock.calls[0]![1]).toMatchObject({ locale: 'en' })
  })

  it('marks a dropped filter as an inexact answer, so it is not stored under that URL', async () => {
    const { cms } = fakeCms(() => listOf([job()]))

    const result = await loadJobListing({ cms, now: NOW, search: '?category=made-up', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.filters).toEqual({})
    expect(result.view.inexact).toBe(true)
  })

  it('is exact for the filters it does apply', async () => {
    const { cms } = fakeCms(() => listOf([job()]))

    const result = await loadJobListing({ cms, now: NOW, search: '?category=trades&q=chef', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.inexact).toBe(false)
  })

  it('marks a page past the end as inexact, because it renders another page', async () => {
    const { cms } = fakeCms((options: { page: number }) =>
      options.page === 99
        ? listOf([], { limit: 20, page: 99, totalDocs: 25 })
        : listOf([job()], { limit: 20, page: 2, totalDocs: 25 }),
    )

    const result = await loadJobListing({ cms, now: NOW, search: '?page=99', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.inexact).toBe(true)
  })

  it('drops a job that cannot be rendered rather than failing the page', async () => {
    const { cms } = fakeCms(() => listOf([job(), job({ id: 103, slug: null })]))

    const result = await loadJobListing({ cms, now: NOW, search: '', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.jobs).toHaveLength(1)
    expect(result.view.total).toBe(2)
  })
})

const pageCache = () => {
  const store = new Map<string, Response>()
  const cache: CacheLike & { store: typeof store } = {
    async match(request) {
      const hit = store.get(request.url)
      return hit ? hit.clone() : undefined
    },
    async put(request, response) {
      store.set(request.url, response.clone())
    },
    store,
  }
  return cache
}

const renderView = (view: { summary: string }) =>
  Promise.resolve(
    new Response(`<html>${view.summary}</html>`, { headers: { 'content-type': 'text/html' }, status: 200 }),
  )

describe('serveJobListing', () => {
  it('answers junk and unsorted parameters with a 301 before the cache or the CMS is asked @S-024', async () => {
    const cache = pageCache()
    const { cms, find, findAll } = fakeCms(() => listOf([job()]))
    const render = vi.fn(renderView)
    const base = { cache, cms, now: NOW, render, site: 'vwok', tenant }

    // Prime the cache with the canonical page: the junk URL shares its key.
    await serveJobListing({ ...base, search: '?q=chef' })
    find.mockClear()
    findAll.mockClear()
    render.mockClear()

    const junk = await serveJobListing({ ...base, search: '?foo=1&q=chef&utm_source=news' })
    expect(junk.status).toBe(301)
    expect(junk.headers.get('location')).toBe('/jobs?q=chef&utm_source=news')
    expect(find).not.toHaveBeenCalled()
    expect(findAll).not.toHaveBeenCalled()
    expect(render).not.toHaveBeenCalled()

    // A tracking tag alone is a hit on the canonical entry, not a redirect.
    const tagged = await serveJobListing({ ...base, search: '?q=chef&utm_source=news' })
    expect(tagged.status).toBe(200)
    expect(render).not.toHaveBeenCalled()
  })

  it('redirects a clean-path section that repeats its own filter, and caches nothing for it @S-024', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))
    const base = { cache, cms, now: NOW, render: renderView, site: 'vwok', tenant }

    const copy = await serveJobListing({ ...base, search: '?q=chef&category=trades', segments: ['trades'] })

    expect(copy.status).toBe(301)
    expect(copy.headers.get('location')).toBe('/jobs/trades?q=chef')

    // Unsorted as well, which only the URL can tell: the path's filter is known after the CMS read.
    const messy = await serveJobListing({ ...base, search: '?category=trades&q=chef', segments: ['trades'] })
    const next = new URL(messy.headers.get('location')!, 'https://x.invalid')
    const settled = await serveJobListing({ ...base, search: next.search, segments: ['trades'] })
    expect(settled.headers.get('location')).toBe('/jobs/trades?q=chef')
    expect([...cache.store.keys()].filter((url) => url.includes('/page/'))).toHaveLength(0)
  })

  it('filters by salary band and date posted, and keys each choice on its own @S-017 @S-018', async () => {
    const cache = pageCache()
    const { cms, find } = fakeCms(() => listOf([job()]))
    const base = { cache, cms, now: NOW, render: renderView, site: 'vwok', tenant }

    await serveJobListing({ ...base, search: '?salary=50000-100000&posted=week' })
    await serveJobListing({ ...base, search: '?salary=under-50000' })

    const clauses = JSON.stringify(find.mock.calls[0]![1])
    expect(clauses).toContain('"salaryBand":{"equals":31}')
    expect(clauses).toContain('"publishedAt":{"greater_than_equal":"2026-05-25T00:00:00.000Z"}')
    expect(clauses).toContain('"publishedAt":{"less_than_equal":"2026-06-01T00:00:00.000Z"}')
    expect([...cache.store.keys()].filter((url) => url.includes('/page/'))).toHaveLength(2)
  })

  it('renders once and serves the stored HTML on the next request', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))

    const options = { cache, cms, now: NOW, render: renderView, search: '', site: 'vwok', tenant }
    const first = await serveJobListing(options)
    const second = await serveJobListing(options)

    const firstBody = await first.text()
    expect(firstBody).toContain('1 jobs')
    expect(await second.text()).toBe(firstBody)
    expect(first.headers.get('cache-control')).toBe('public, max-age=60')
    expect(first.headers.get('cache-tag')).toBe('site:vwok,site:vwok:jobs')
  })

  it('answers a cache hit without asking the CMS at all', async () => {
    const cache = pageCache()
    const { cms, find } = fakeCms(() => listOf([job()]))
    const options = { cache, cms, now: NOW, render: renderView, search: '?q=chef', site: 'vwok', tenant }

    await serveJobListing(options)
    const calls = find.mock.calls.length
    find.mockClear()

    const hit = await serveJobListing(options)

    expect(await hit.text()).toContain('1 jobs')
    // A five-minute cache that still queries the CMS on every request saves nothing.
    expect(find).not.toHaveBeenCalled()
    expect(calls).toBeGreaterThan(0)
  })

  it('rate-limits a keyword search that misses the cache, and never a hit or a plain listing @S-241', async () => {
    const cache = pageCache()
    const { cms, find } = fakeCms(() => listOf([job()]))
    const limit = vi.fn(async () => ({ success: false }))
    const searchRateLimit = { key: '203.0.113.7', limiter: { limit } }
    const base = { cache, cms, now: NOW, render: renderView, searchRateLimit, site: 'vwok', tenant }

    const blocked = await serveJobListing({ ...base, search: '?q=chef' })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBe('60')
    expect(blocked.headers.get('cache-control')).toBe('no-store')
    expect(find).not.toHaveBeenCalled()
    expect(limit).toHaveBeenCalledWith({ key: '203.0.113.7' })

    limit.mockClear()
    expect((await serveJobListing({ ...base, search: '' })).status).toBe(200)
    expect(limit).not.toHaveBeenCalled()

    limit.mockResolvedValue({ success: true })
    expect((await serveJobListing({ ...base, search: '?q=chef' })).status).toBe(200)
    limit.mockClear()
    // The page is now cached, so the same search is answered without spending the allowance.
    expect((await serveJobListing({ ...base, search: '?q=chef' })).status).toBe(200)
    expect(limit).not.toHaveBeenCalled()
  })

  it('lets a search through when the limiter itself fails', async () => {
    const { cms } = fakeCms(() => listOf([job()]))
    const limiter = { limit: vi.fn(async () => { throw new Error('binding down') }) }
    const response = await serveJobListing({
      cache: pageCache(), cms, now: NOW, render: renderView, search: '?q=chef',
      searchRateLimit: { key: 'k', limiter }, site: 'vwok', tenant,
    })

    expect(response.status).toBe(200)
  })

  it('does not store a made-up filter, so junk slugs cannot fill the cache', async () => {
    const cache = pageCache()
    const { cms, find } = fakeCms(() => listOf([job()]))
    const base = { cache, cms, now: NOW, render: renderView, site: 'vwok', tenant }

    const one = await serveJobListing({ ...base, search: '?category=made-up-a' })
    const two = await serveJobListing({ ...base, search: '?category=made-up-b' })

    // Same HTML both times, and neither is kept: the URL claims a filter the listing did not apply.
    expect(await one.text()).toBe(await two.text())
    expect(one.headers.get('cache-control')).toBe('no-store')
    expect([...cache.store.keys()].filter((url) => url.includes('/page/'))).toHaveLength(0)
    // Two requests, each asking for the featured block and then the list.
    expect(find).toHaveBeenCalledTimes(4)
  })

  it('still caches a slug the tenant does have, so real filters are held', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))
    const base = { cache, cms, now: NOW, render: renderView, site: 'vwok', tenant }

    const first = await serveJobListing({ ...base, search: '?category=trades' })

    expect(first.headers.get('cache-control')).toBe('public, max-age=60')
    expect([...cache.store.keys()].filter((url) => url.includes('/page/'))).toHaveLength(1)
  })

  it('gives a different filter set a different entry, so a hit is never the wrong page', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))
    const base = { cache, cms, now: NOW, render: renderView, site: 'vwok', tenant }

    const chef = await serveJobListing({ ...base, search: '?q=chef' })
    const clerk = await serveJobListing({ ...base, search: '?q=clerk' })

    expect(chef.headers.get('cache-tag')).toBe('site:vwok,site:vwok:jobs')
    expect([...cache.store.keys()].filter((url) => url.includes('/page/'))).toHaveLength(2)
    expect(await clerk.text()).toBe(await chef.text())
  })

  it('renders again after the site tag is purged, so a changed job reaches every listing', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))
    const render = vi.fn(renderView)
    const options = { cache, cms, now: NOW, render, search: '', site: 'vwok', tenant }

    await serveJobListing(options)
    await serveJobListing(options)
    expect(render).toHaveBeenCalledTimes(1)

    await purgeTags(jobListingCacheTags('vwok'), { cache })
    await serveJobListing(options)

    expect(render).toHaveBeenCalledTimes(2)
  })

  it('keeps a missing section out of the cache and answers 404', async () => {
    const cache = pageCache()
    const renderSpy = vi.fn(renderView)
    const { cms } = fakeCms(() => listOf([]))

    const response = await serveJobListing({
      cache,
      cms,
      locked: { type: 'nope' },
      basePath: '/jobs/type/nope',
      now: NOW,
      render: renderSpy,
      search: '',
      site: 'vwok',
      tenant,
    })

    expect(response.status).toBe(404)
    expect(renderSpy).not.toHaveBeenCalled()
    expect([...cache.store.keys()].filter((url) => url.includes('/page/'))).toHaveLength(0)
  })

  it('holds the listing for five minutes even under a written version, because expiry is clock-derived @S-242', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))
    const store = createMemoryContentVersionStore({ vwok: 'v1' })

    const response = await serveJobListing({ cache, cms, now: NOW, render: renderView, search: '', site: 'vwok', store, tenant })

    // The browser revalidates after a minute; the stored edge entry is held for five minutes.
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
    const stored = [...cache.store.entries()].find(([url]) => url.includes('/page/'))?.[1]
    expect(stored?.headers.get('cache-control')).toBe('public, max-age=300')
  })

  it('renders fresh after the content version is bumped, without a purge @S-240', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))
    const store = createMemoryContentVersionStore({ vwok: 'v1' })
    const render = vi.fn(renderView)
    const options = { cache, cms, now: NOW, render, search: '', site: 'vwok', store, tenant }

    await serveJobListing(options)
    await serveJobListing(options)
    expect(render).toHaveBeenCalledTimes(1)

    store.values.set('content-version:vwok', 'v2')
    await serveJobListing(options)

    // The old entry is unreachable rather than purged: the new key has no copy in this colo.
    expect(render).toHaveBeenCalledTimes(2)
  })

  it('accepts a version read once for a whole request, so one page reads KV once @S-240', async () => {
    const cache = pageCache()
    const { cms } = fakeCms(() => listOf([job()]))
    const get = vi.fn(async () => 'v9')
    const store = { get, put: async () => {} }

    await serveJobListing({ cache, cms, now: NOW, render: renderView, search: '', site: 'vwok', store, tenant, version: 'v9' })

    expect(get).not.toHaveBeenCalled()
  })
})

describe('resolveFilterPath (clean filter URLs) @S-014 @S-015 @S-016', () => {
  it('names the filter one slug stands for', () => {
    expect(resolveFilterPath(['trades'], facets)).toEqual({ basePath: '/jobs/trades', locked: { category: 'trades' } })
    expect(resolveFilterPath(['full-time'], facets)).toEqual({
      basePath: '/jobs/full-time',
      locked: { type: 'full-time' },
    })
    expect(resolveFilterPath(['efate'], facets)).toEqual({ basePath: '/jobs/efate', locked: { location: 'efate' } })
  })

  it('takes a location then a category for two segments, and nothing else', () => {
    expect(resolveFilterPath(['port-vila', 'trades'], facets)).toEqual({
      basePath: '/jobs/port-vila/trades',
      locked: { category: 'trades', location: 'port-vila' },
    })
    expect(resolveFilterPath(['trades', 'port-vila'], facets)).toBeNull()
    expect(resolveFilterPath(['port-vila', 'voluntary'], facets)).toBeNull()
    expect(resolveFilterPath(['a', 'b', 'c'], facets)).toBeNull()
    expect(resolveFilterPath(['nope'], facets)).toBeNull()
    expect(resolveFilterPath([], facets)).toBeNull()
  })

  it('encodes the slug in the path and prefers category over type over location', () => {
    const clash: ListingFacets = {
      categories: [{ id: 1, name: 'Boat', slug: 'boat' }],
      locations: [{ id: 2, name: 'Boat', parentID: null, slug: 'boat' }],
      salaryBands: [],
      types: [],
    }
    expect(resolveFilterPath(['boat'], clash)?.locked).toEqual({ category: 'boat' })
    expect(resolveFilterPath(['café'], { ...clash, categories: [{ id: 1, name: 'Café', slug: 'café' }] })?.basePath).toBe(
      '/jobs/caf%C3%A9',
    )
  })

  it('loads a clean path through loadJobListing, or reports it as no section', async () => {
    const { cms, find } = fakeCms(() => listOf([job()]))
    const result = await loadJobListing({ cms, now: NOW, search: '', segments: ['port-vila', 'trades'], tenant })

    expect(result.found).toBe(true)
    if (!result.found) return
    expect(result.view.filters).toMatchObject({ category: 'trades', location: 'port-vila' })
    expect(result.view.href(2)).toBe('/jobs/port-vila/trades?page=2')
    expect(JSON.stringify((find.mock.calls[0] as unknown as [string, { where: unknown }])[1].where)).toContain(
      '{"location":{"in":[12]}}',
    )

    const none = fakeCms(() => listOf([]))
    await expect(
      loadJobListing({ cms: none.cms, now: NOW, search: '', segments: ['nope'], tenant }),
    ).resolves.toEqual({ found: false, reason: 'unknown-section' })
    expect(none.find).not.toHaveBeenCalled()
  })
})

describe('the featured block above the listing @S-012', () => {
  const featuredRow = { expiresAt: '2026-07-01T00:00:00Z', placement: 'featured-in-listings', startsAt: '2026-05-01T00:00:00Z' }
  const featuredJob = (id: number, slug: string) => job({ id, placements: [featuredRow], slug, title: slug })

  /** Answers the featured query (it carries the placement filter) and the list query apart. */
  const split = (featured: Partial<ListingJob>[], rest: Partial<ListingJob>[], restTotal = rest.length) =>
    fakeCms((options) =>
      JSON.stringify(options).includes('placements.placement')
        ? listOf(featured)
        : listOf(rest, { page: options.page, totalDocs: restTotal }),
    )

  it('asks for live, started, unended featured jobs that match the filters, newest first', async () => {
    const { cms, find } = split([], [])

    await loadJobListing({ cms, now: NOW, search: 'category=trades', tenant })

    const [, query] = find.mock.calls[0]! as unknown as [string, { limit: number; sort: string[]; where: unknown }]
    const where = JSON.stringify(query.where)
    expect(where).toContain('"placements.placement":{"equals":"featured-in-listings"}')
    expect(where).toContain('"placements.startsAt":{"less_than_equal":"2026-06-01T00:00:00.000Z"}')
    expect(where).toContain('"placements.expiresAt":{"greater_than":"2026-06-01T00:00:00.000Z"}')
    expect(where).toContain('"status":{"equals":"published"}')
    expect(where).toContain('"categories":{"in":[2]}')
    expect(query.limit).toBe(FEATURED_CANDIDATE_PAGE_SIZE)
    expect(query.sort).toEqual(['-publishedAt', '-id'])
  })

  it('puts the featured jobs first and leaves them out of the list, so no card shows twice', async () => {
    const { cms, find } = split([featuredJob(1, 'welder'), featuredJob(2, 'baker')], [job({ id: 3, slug: 'clerk', title: 'Clerk' })])

    const result = await loadJobListing({ cms, now: NOW, search: '', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.featured.map((entry) => entry.title)).toEqual(['welder', 'baker'])
    expect(result.view.featured.every((entry) => entry.featured === true)).toBe(true)
    expect(result.view.jobs.map((entry) => entry.title)).toEqual(['Clerk'])
    expect(JSON.stringify(listCall(find)[1].where)).toContain('"id":{"not_in":[1,2]}')
  })

  it('shows the block on page 1 only, but leaves the same jobs out of every page', async () => {
    const { cms, find } = split([featuredJob(1, 'welder')], [job({ id: 3 })], 45)

    const first = await loadJobListing({ cms, now: NOW, search: '', tenant })
    const second = await loadJobListing({ cms, now: NOW, search: 'page=2', tenant })

    if (!first.found || !second.found) throw new Error('expected views')
    expect(first.view.featured).toHaveLength(1)
    expect(second.view.page).toBe(2)
    expect(second.view.featured).toEqual([])
    expect(JSON.stringify(listCall(find)[1].where)).toContain('"id":{"not_in":[1]}')
  })

  it('does not feature a job whose placement ended or has not started, whatever the query returned', async () => {
    const ended = job({ id: 1, placements: [{ ...featuredRow, expiresAt: '2026-05-15T00:00:00Z' }], slug: 'ended' })
    const later = job({ id: 2, placements: [{ ...featuredRow, startsAt: '2026-06-10T00:00:00Z' }], slug: 'later' })
    const { cms, find } = split([ended, later], [ended, later])

    const result = await loadJobListing({ cms, now: NOW, search: '', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.featured).toEqual([])
    // Nothing is left out of the list when nothing is shown above it.
    expect(JSON.stringify(listCall(find)[1].where)).not.toContain('"id":{"not_in"')
    expect(result.view.jobs).toHaveLength(2)
  })

  it('keeps a featured job the card cannot draw in the list instead of losing it', async () => {
    const nameless = job({ companyName: null, id: 1, organisation: null, placements: [featuredRow], slug: 'no-org' })
    const { cms, find } = split([nameless, featuredJob(2, 'baker')], [])

    const result = await loadJobListing({ cms, now: NOW, search: '', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.featured.map((entry) => entry.title)).toEqual(['baker'])
    expect(JSON.stringify(listCall(find)[1].where)).toContain('"not_in":[2]')
  })

  it('shows at most the block limit, newest first, and keeps the rest in the list', async () => {
    const many = Array.from({ length: FEATURED_BLOCK_LIMIT + 3 }, (_, index) => featuredJob(index + 1, `job-${index + 1}`))
    const { cms } = split(many, [])

    const result = await loadJobListing({ cms, now: NOW, search: '', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.featured).toHaveLength(FEATURED_BLOCK_LIMIT)
    expect(result.view.featured[0]?.title).toBe('job-1')
  })

  it('keeps reading candidates past ones that fail the exact check, so a valid featured job is not hidden behind them', async () => {
    const stale = (id: number) => job({ id, placements: [{ ...featuredRow, expiresAt: '2026-05-15T00:00:00Z' }], slug: `stale-${id}` })
    const pages: Partial<ListingJob>[][] = [
      Array.from({ length: FEATURED_CANDIDATE_PAGE_SIZE }, (_, index) => stale(index + 1)),
      [featuredJob(99, 'valid')],
    ]
    const { cms, find } = fakeCms((options) => {
      if (!JSON.stringify(options).includes('placements.placement')) return listOf([])
      return listOf(pages[options.page - 1] ?? [], { hasNextPage: options.page < pages.length, page: options.page })
    })

    const result = await loadJobListing({ cms, now: NOW, search: '', tenant })

    if (!result.found) throw new Error('expected a view')
    expect(result.view.featured.map((entry) => entry.title)).toEqual(['valid'])
    expect(find.mock.calls.filter(([, options]) => JSON.stringify(options).includes('placements.placement'))).toHaveLength(2)
  })

  it('stops at the page cap however many candidates keep failing', async () => {
    const stale = job({ id: 1, placements: [{ ...featuredRow, expiresAt: '2026-05-15T00:00:00Z' }] })
    const { cms, find } = fakeCms((options) =>
      JSON.stringify(options).includes('placements.placement')
        ? listOf([stale], { hasNextPage: true, page: options.page })
        : listOf([]),
    )

    await loadJobListing({ cms, now: NOW, search: '', tenant })

    expect(find.mock.calls.filter(([, options]) => JSON.stringify(options).includes('placements.placement'))).toHaveLength(FEATURED_CANDIDATE_PAGES)
  })

  it('is cached with the page, so a featured block costs no CMS read on a hit', async () => {
    const cache = pageCache()
    const { cms, find } = split([featuredJob(1, 'welder')], [job({ id: 3 })])
    const options = {
      cache,
      cms,
      now: NOW,
      render: async (view: { featured: unknown[] }) => new Response(`featured:${view.featured.length}`),
      search: '',
      site: 'vwok',
      tenant,
    }

    await serveJobListing(options as never)
    find.mockClear()
    const hit = await serveJobListing(options as never)

    expect(await hit.text()).toBe('featured:1')
    expect(find).not.toHaveBeenCalled()
  })
})
