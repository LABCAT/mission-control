import { experimental_AstroContainer as AstroContainer } from 'astro/container'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import BaseLayout from './BaseLayout.astro'
import JobDetailPage from './JobDetailPage.astro'
import JobsPage from './JobsPage.astro'
import PageView from './PageView.astro'
import { jobDetailView, toJobDetail } from '../jobs/detail'
import { jobFilterDefinitions, jobListingView, type ListingFacets } from '../jobs/listing'
import type { PageView as PageViewData } from '../pages/view'
import { tenantJobPageSettings } from '../tenant/job-page-settings'
import type { SiteTenant } from '../tenant/types'
import type { JobSummary } from '../types'

let container: Awaited<ReturnType<typeof AstroContainer.create>>

beforeAll(async () => {
  container = await AstroContainer.create()
})

const tenant: SiteTenant = { currency: 'VUV', currencyMinorUnits: 0, defaultLocale: 'en', name: 'Vanuatu Wok', slug: 'vwok' }

const banner = {
  alt: 'Hire local',
  blockType: 'banner',
  desktopImage: { height: 200, id: 1, url: '/media/wide.png', width: 1200 },
  href: '/jobs',
  mobileImage: { height: 300, id: 2, url: '/media/narrow.png', width: 600 },
  priority: true,
}

describe('the header banner on every page @S-003', () => {
  const draw = (locals: Record<string, unknown>) =>
    container.renderToString(BaseLayout, {
      locals,
      props: { path: '/', tenant, title: 'Home' },
      slots: { default: '<p>content</p>' },
    })

  it('draws the banner above the content, with both images, the link and its size reserved', async () => {
    const html = await draw({ headerBanner: async () => banner })

    expect(html).toContain('/media/wide.png')
    expect(html).toContain('srcset="/media/narrow.png"')
    expect(html).toContain('href="/jobs"')
    expect(html).toContain('alt="Hire local"')
    // Width, height and the aspect ratio are set, so the image cannot move what is under it.
    expect(html).toContain('width="1200"')
    expect(html).toContain('height="200"')
    expect(html).toContain('--rp-banner-ratio: 1200 / 200')
    expect(html).toContain('--rp-banner-ratio-mobile: 600 / 300')
    expect(html).toContain('fetchpriority="high"')
    expect(html.indexOf('/media/wide.png')).toBeLessThan(html.indexOf('<p>content</p>'))
  })

  it('draws nothing when the site has no banner or the loader fails, and the page still renders', async () => {
    for (const locals of [{}, { headerBanner: async () => null }, { headerBanner: async () => Promise.reject(new Error('down')) }]) {
      const html = await draw(locals)

      expect(html).not.toContain('rp-banner')
      expect(html).toContain('<p>content</p>')
    }
  })

  it('is the same HTML for every visitor and ships no script of its own', async () => {
    const one = await draw({ headerBanner: async () => banner })
    const two = await draw({ headerBanner: async () => banner })

    expect(one).toBe(two)
    expect(one.match(/<script[^>]*>/g) ?? []).toHaveLength(2)
  })
})

describe('the listing page', () => {
  const facets: ListingFacets = { categories: [], locations: [], salaryBands: [], types: [] }
  const card = (id: number, title: string, extra: Partial<JobSummary> = {}): JobSummary => ({
    id,
    organisation: { name: 'Santo Bakery' },
    title,
    url: `/jobs/${title.toLowerCase().replace(/\W+/g, '-')}`,
    ...extra,
  })
  const view = (input: { featured?: JobSummary[]; jobs?: JobSummary[]; page?: number; total?: number } = {}) =>
    jobListingView({
      basePath: '/jobs',
      definitions: jobFilterDefinitions(facets),
      facets,
      featured: input.featured ?? [],
      filters: {},
      jobs: input.jobs ?? [],
      page: input.page ?? 1,
      pageSize: 20,
      total: input.total ?? (input.jobs ?? []).length,
    })
  const render = (data: ReturnType<typeof view>, extra: Record<string, unknown> = {}) =>
    container.renderToString(JobsPage, { props: { path: '/jobs', tenant, title: 'Jobs', view: data, ...extra } })

  describe('featured jobs @S-012', () => {
    const featured = [card(1, 'Welder', { featured: true })]
    const jobs = [card(2, 'Newest'), card(3, 'Older')]

    it('puts the featured block first, then all jobs, with one heading level apiece', async () => {
      const html = await render(view({ featured, jobs }))

      expect(html).toContain('Featured jobs')
      expect(html).toContain('All jobs')
      expect(html.indexOf('Welder')).toBeLessThan(html.indexOf('All jobs'))
      expect(html.indexOf('All jobs')).toBeLessThan(html.indexOf('Newest'))
      expect(html.indexOf('Newest')).toBeLessThan(html.indexOf('Older'))
      // Section headings are h2 and the cards under them h3, so the outline has no gap.
      expect(html).toMatch(/<h3[^>]*>\s*<a[^>]*>\s*Welder/)
      expect(html).not.toMatch(/<h2[^>]*>\s*<a[^>]*>\s*Newest/)
      expect(html).toContain('Featured</li>')
    })

    it('draws a plain listing, with no featured heading and h2 cards, when nothing is featured', async () => {
      const html = await render(view({ jobs }))

      expect(html).not.toContain('Featured jobs')
      expect(html).not.toContain('All jobs')
      expect(html).toMatch(/<h2[^>]*>[\s\S]*?Newest/)
    })

    it('is not an empty listing when every matching job is featured', async () => {
      const html = await render(view({ featured, jobs: [], total: 0 }))

      expect(html).toContain('Welder')
      expect(html).not.toContain('No jobs are listed yet.')
      expect(html).not.toContain('All jobs')
    })

    it('says so when there is nothing at all', async () => {
      expect(await render(view())).toContain('No jobs are listed yet.')
    })

    it('draws the block as plain server HTML: nothing is hydrated', async () => {
      const html = await render(view({ featured, jobs }), { islands: false })

      expect(html).not.toContain('astro-island')
      expect(html).not.toContain('type="module"')
    })
  })

  describe('recently viewed @S-007', () => {
    const jobs = [card(2, 'Newest')]

    it('draws the hidden list and the Viewed pill when the site turns it on', async () => {
      const html = await render(view({ jobs }), { islands: false, recentlyViewed: true })

      expect(html).toContain('data-recently-viewed')
      expect(html).toMatch(/<section[^>]*data-recently-viewed[^>]*hidden/)
      expect(html).toContain('data-viewed-label')
      // After the list, so it appearing moves nothing the visitor has already seen.
      expect(html.indexOf('Newest')).toBeLessThan(html.indexOf('data-recently-viewed'))
    })

    it('draws neither by default, so a page that wants no script keeps none', async () => {
      const html = await render(view({ jobs }), { islands: false })

      expect(html).not.toContain('data-recently-viewed')
      expect(html).not.toContain('data-viewed-label')
    })

    it('marks each card with the id the pill is matched on', async () => {
      const html = await render(view({ jobs: [card(2, 'Head Chef')] }), { islands: false, recentlyViewed: true })

      // A summary with an id uses it; the vwok summaries have none and fall back to the path,
      // which is what the job page records.
      expect(html).toContain('data-job-id="2"')
    })
  })
})

describe('the home page @S-007', () => {
  const view: PageViewData = {
    metadata: { description: 'Jobs.', noindex: false, title: 'Home' },
    page: { id: 1, role: 'home', title: 'Home' },
    path: '/',
    segments: [],
    trail: [],
  }
  const draw = (data: PageViewData, recentlyViewed?: boolean) =>
    container.renderToString(PageView, { props: { components: {}, menus: [], recentlyViewed, tenant, view: data } })

  it('shows recently viewed only on the home page, and only when the site asks', async () => {
    expect(await draw(view, true)).toContain('data-recently-viewed')
    expect(await draw(view)).not.toContain('data-recently-viewed')
    expect(await draw({ ...view, path: '/about' }, true)).not.toContain('data-recently-viewed')
  })
})

describe('the job page records the view @S-007', () => {
  const doc = {
    id: 7,
    organisation: { approved: true, id: 3, name: 'Santo Bakery', pageEnabled: false, slug: 'santo-bakery' },
    slug: 'head chef',
    status: 'published',
    title: 'Head Chef',
  } as never
  const draw = (status: 'expired' | 'live') =>
    container.renderToString(JobDetailPage, {
      props: {
        view: jobDetailView({ detail: toJobDetail(doc, {})!, settings: tenantJobPageSettings({}), status, tenant }),
      },
    })

  it('stores the same id the listing cards use (the job path) with the title to list it by', async () => {
    const html = await draw('live')

    expect(html).toContain('data-viewed-job-id="/jobs/head%20chef"')
    expect(html).toContain('data-viewed-job-title="Head Chef"')
    expect(html).toContain('data-viewed-job-url="/jobs/head%20chef"')
  })

  it('does not record a closed job, which the list should not send anyone back to', async () => {
    expect(await draw('expired')).not.toContain('data-viewed-job-id')
  })
})

describe('the footer text, tagline and language from site settings on every page @S-400', () => {
  const draw = (locals: Record<string, unknown>) =>
    container.renderToString(BaseLayout, {
      locals,
      props: { path: '/', tenant, title: 'Home' },
      slots: { default: '<p>content</p>' },
    })

  it('draws them, and the banner from the same read', async () => {
    const html = await draw({
      siteSettings: async () => ({ banner, footerText: 'Open Monday to Friday', lang: 'en-VU', tagline: 'Jobs in Vanuatu' }),
    })

    expect(html).toContain('<html lang="en-VU"')
    expect(html).toContain('Open Monday to Friday')
    expect(html).toContain('Jobs in Vanuatu')
    expect(html).toContain('/media/wide.png')
  })

  it('draws a page with none of them as before', async () => {
    const html = await draw({ siteSettings: async () => ({ banner: null, footerText: null, lang: null, logo: null, siteName: null, tagline: null }) })

    expect(html).toContain('<html lang="en"')
    expect(html).not.toContain('lp-footer__text')
    expect(html).not.toContain('lp-footer__tagline')
  })

  it('draws the logo and site name from site settings in place of the built-in ones (PJ-141)', async () => {
    const html = await draw({
      siteSettings: async () => ({
        banner: null,
        footerText: null,
        lang: null,
        logo: { alt: 'Uploaded logo', height: 100, url: '/media/uploaded-logo.png', width: 400 },
        siteName: 'Settings Name',
        tagline: null,
      }),
    })

    expect(html).toContain('/media/uploaded-logo.png')
    expect(html).toContain('alt="Uploaded logo"')
    expect(html).toContain('<meta property="og:site_name" content="Settings Name"')

    const noLogo = await draw({
      siteSettings: async () => ({ banner: null, footerText: null, lang: null, logo: null, siteName: 'Settings Name', tagline: null }),
    })
    expect(noLogo).toContain('og:site_name" content="Settings Name"')
  })

  it('ends the page title and og:title with the site name from site settings (PJ-145)', async () => {
    const settings = { banner: null, footerText: null, lang: null, logo: null, siteName: 'Settings Name', tagline: null }
    const html = await container.renderToString(BaseLayout, {
      locals: { siteSettings: async () => settings },
      props: { path: '/contact', tenant, title: `Contact | ${tenant.name}` },
      slots: { default: '<p>content</p>' },
    })

    expect(html).toContain('<title>Contact | Settings Name</title>')
    expect(html).toContain('og:title" content="Contact | Settings Name"')
    expect(html).not.toContain(`| ${tenant.name}`)

    const none = await container.renderToString(BaseLayout, {
      locals: { siteSettings: async () => ({ ...settings, siteName: null }) },
      props: { path: '/contact', tenant, title: `Contact | ${tenant.name}` },
      slots: { default: '<p>content</p>' },
    })
    expect(none).toContain(`<title>Contact | ${tenant.name}</title>`)
  })

  it('still draws the page when the settings cannot be read', async () => {
    const html = await draw({ siteSettings: async () => Promise.reject(new Error('down')) })

    expect(html).toContain('<p>content</p>')
  })
})

describe('the site menus on a page that draws none of its own @S-002', () => {
  const menus = [
    { label: 'Top bar', links: [{ href: '/account/sign-in', label: 'Sign in', newTab: false }], location: 'top' },
    { label: 'Primary', links: [{ href: '/jobs', label: 'Jobs', newTab: false }], location: 'primary' },
    { label: 'Footer', links: [{ href: '/contact', label: 'Contact', newTab: false }], location: 'footer' },
  ]
  const draw = (locals: Record<string, unknown>, slots: Record<string, string> = {}, props: Record<string, unknown> = {}) =>
    container.renderToString(BaseLayout, {
      locals,
      props: { path: '/jobs', tenant, title: 'Jobs', ...props },
      slots: { default: '<p>content</p>', ...slots },
    })

  // PJ-141: only CMS pages, the alert pages and the 404 drew the menus, so /jobs, a job, sign-in and
  // every account page had nothing to navigate by but the logo.
  it('draws the top, main and footer menus from the app loader', async () => {
    const html = await draw({ siteMenus: async () => menus })

    expect(html).toContain('aria-label="Top bar"')
    expect(html).toContain('href="/account/sign-in"')
    expect(html).toContain('aria-label="Main"')
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('href="/contact"')
  })

  it('leaves a page that draws its own menus alone', async () => {
    const loader = vi.fn(async () => menus)
    const html = await draw({ siteMenus: loader }, { nav: '<nav aria-label="Main"><a href="/own">Own</a></nav>', 'footer-nav': '<nav aria-label="Footer">f</nav>' })

    expect(loader).not.toHaveBeenCalled()
    expect(html).toContain('href="/own"')
    expect(html).not.toContain('href="/account/sign-in"')
  })

  it('draws the page with no menus when the loader fails or there is none', async () => {
    for (const locals of [{}, { siteMenus: async () => Promise.reject(new Error('down')) }]) {
      const html = await draw(locals)
      expect(html).toContain('<p>content</p>')
      expect(html).not.toContain('aria-label="Main"')
    }
  })
})
