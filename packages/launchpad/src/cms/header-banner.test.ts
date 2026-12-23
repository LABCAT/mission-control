import { describe, expect, it, vi } from 'vitest'

import { loadHeaderBanner } from './header-banner'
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
