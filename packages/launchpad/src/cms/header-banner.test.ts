import { describe, expect, it, vi } from 'vitest'

import { bumpContentVersions, createMemoryContentVersionStore } from '@mission-control/content-cache'

import { loadHeaderBanner, loadSiteSettings } from './header-banner'
import type { CacheLike } from './cache'

const banner = {
  alt: 'Hire local',
  blockType: 'banner',
  desktopImage: { height: 200, id: 1, url: '/media/wide.png', width: 1200 },
  href: '/jobs',
  mobileImage: { height: 300, id: 2, url: '/media/narrow.png', width: 600 },
}

const cmsOf = (docs: unknown[]) => {
  const find = vi.fn(async () => ({ docs }))
  return { cms: { find } as never, find }
}

const memoryCache = (): CacheLike => {
  const store = new Map<string, Response>()
  return {
    match: async (request) => store.get(request.url)?.clone(),
    put: async (request, response) => void store.set(request.url, response.clone()),
  }
}

describe('loadHeaderBanner @S-003', () => {
  it('reads the settings document at depth 2 in the tenant language and returns its banner, loaded eagerly', async () => {
    const { cms, find } = cmsOf([{ headerBanner: [banner] }])

    const result = await loadHeaderBanner({ cms, locale: 'en', site: 'vwok' })

    expect(find).toHaveBeenCalledWith('site-settings', { depth: 2, limit: 1, locale: 'en' })
    expect(result).toMatchObject({ alt: 'Hire local', blockType: 'banner', href: '/jobs', priority: true })
    expect(result?.desktopImage).toMatchObject({ url: '/media/wide.png' })
  })

  it('is null when the site has no banner, no settings document or a block that is not a banner', async () => {
    expect(await loadHeaderBanner({ ...cmsOf([{ headerBanner: [] }]), site: 'a' })).toBeNull()
    expect(await loadHeaderBanner({ ...cmsOf([{}]), site: 'b' })).toBeNull()
    expect(await loadHeaderBanner({ ...cmsOf([]), site: 'c' })).toBeNull()
    expect(await loadHeaderBanner({ ...cmsOf([{ headerBanner: [{ blockType: 'hero' }] }]), site: 'd' })).toBeNull()
  })

  it('shows no banner rather than failing the page when the CMS is down, and does not cache that', async () => {
    const cache = memoryCache()
    const down = { find: vi.fn().mockRejectedValue(new Error('CMS request failed')) } as never
    expect(await loadHeaderBanner({ cache, cms: down, site: 'vwok' })).toBeNull()

    const { cms } = cmsOf([{ headerBanner: [banner] }])
    expect(await loadHeaderBanner({ cache, cms, site: 'vwok' })).not.toBeNull()
  })

  it('is held at the edge, so a warm page costs no CMS read for the banner', async () => {
    const cache = memoryCache()
    const { cms, find } = cmsOf([{ headerBanner: [banner] }])

    await loadHeaderBanner({ cache, cms, site: 'vwok' })
    const again = await loadHeaderBanner({ cache, cms, site: 'vwok' })

    expect(find).toHaveBeenCalledTimes(1)
    expect(again?.alt).toBe('Hire local')
  })
})

describe('loadSiteSettings @S-400', () => {
  // PJ-141: the admin offered footer text, a tagline and a language, and the site read none of them.
  it('returns the footer text, tagline and language a site manager set, trimmed', async () => {
    const { cms } = cmsOf([{ footerText: ' Open Monday to Friday ', headerBanner: [banner], lang: 'en-VU', tagline: 'Jobs in Vanuatu' }])

    expect(await loadSiteSettings({ cms, site: 'vwok-text' })).toMatchObject({
      banner: expect.objectContaining({ blockType: 'banner' }),
      footerText: 'Open Monday to Friday',
      lang: 'en-VU',
      tagline: 'Jobs in Vanuatu',
    })
  })

  it('keeps the logo’s variants for the header picture @S-407', async () => {
    const variants = { 'w320-webp': { url: '/media/logo-320x80.webp', width: 320 } }
    const logo = { alt: 'WOK', height: 100, url: '/media/logo.png', variants, width: 400 }

    expect((await loadSiteSettings({ cms: cmsOf([{ logo }]).cms, site: 'logo-variants' })).logo).toMatchObject({ variants })
  })

  it('returns the site name and a populated logo, and ignores a logo that is only an id (PJ-141)', async () => {
    const logo = { alt: 'WOK', height: 100, id: 3, url: '/media/logo.png', width: 400 }

    expect(await loadSiteSettings({ cms: cmsOf([{ logo, siteName: ' WOK Vanuatu ' }]).cms, site: 'logo' })).toMatchObject({
      logo: { alt: 'WOK', height: 100, url: '/media/logo.png', width: 400 },
      siteName: 'WOK Vanuatu',
    })
    expect((await loadSiteSettings({ cms: cmsOf([{ logo: 3 }]).cms, site: 'logo-id' })).logo).toBeNull()
  })

  it('has nothing for blank fields, a site with no settings document and a failed read', async () => {
    expect(await loadSiteSettings({ cms: cmsOf([{ footerText: '  ', lang: '', tagline: null }]).cms, site: 'blank' })).toEqual({
      banner: null,
      footerText: null,
      lang: null,
      logo: null,
      siteName: null,
      tagline: null,
    })
    expect((await loadSiteSettings({ cms: cmsOf([]).cms, site: 'none' })).footerText).toBeNull()
    const down = { find: vi.fn(async () => Promise.reject(new Error('down'))) } as never
    expect((await loadSiteSettings({ cms: down, site: 'down' })).banner).toBeNull()
  })
})

describe('site settings and the content version @S-003 @S-240', () => {
  it('reads fresh settings once the content version has moved, not the copy cached under the old one', async () => {
    const cache = memoryCache()
    const store = createMemoryContentVersionStore()
    let footer = 'old footer'
    const cms = { find: vi.fn(async () => ({ docs: [{ footerText: footer }] })) } as never

    expect((await loadSiteSettings({ cache, cms, site: 'vwok', store })).footerText).toBe('old footer')

    footer = 'new footer'
    await bumpContentVersions(store, ['vwok'])

    expect((await loadSiteSettings({ cache, cms, site: 'vwok', store })).footerText).toBe('new footer')
  })
})
