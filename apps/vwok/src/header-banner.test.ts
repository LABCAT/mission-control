import { describe, expect, it, vi } from 'vitest'

import { headerBannerLoader } from './header-banner'

describe('headerBannerLoader @S-003', () => {
  it('reads nothing until a page asks for the banner', async () => {
    const read = vi.fn(async () => ({}))

    headerBannerLoader(read)

    expect(read).not.toHaveBeenCalled()
  })

  it('has no banner for a deployment with no CMS', async () => {
    expect(await headerBannerLoader(async () => ({}))()).toBeNull()
  })

  it('reads the site settings for this site, in its language, when the CMS is configured', async () => {
    const find = vi.fn(async () => ({
      docs: [{ headerBanner: [{ blockType: 'banner', desktopImage: { id: 1, url: '/m/wide.png' } }] }],
    }))

    const banner = await headerBannerLoader(
      async () => ({ CMS_URL: 'https://cms.example', SITE_KEY: 'key' }),
      () => ({ find }) as never,
    )()

    expect(find).toHaveBeenCalledWith('site-settings', expect.objectContaining({ depth: 2, limit: 1 }))
    expect(banner?.blockType).toBe('banner')
  })
})
