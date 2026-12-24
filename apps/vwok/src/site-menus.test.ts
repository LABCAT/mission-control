import { describe, expect, it, vi } from 'vitest'

import { siteMenus } from './site-menus'

const docs = {
  menus: [{ id: 1, items: [{ label: 'Jobs', linkType: 'custom', url: '/jobs' }], location: 'primary', name: 'Main' }],
  pages: [],
}

const clientOf = (findAll: (collection: string) => Promise<unknown[]>) => ({ find: vi.fn(), findAll: vi.fn(findAll) }) as never

describe('siteMenus @S-002', () => {
  it('reads the site menus for a page that draws none of its own', async () => {
    const menus = await siteMenus({
      clientFor: () => clientOf(async (collection) => (docs as Record<string, unknown[]>)[collection] ?? []),
      read: async () => ({ CMS_URL: 'https://cms.example', SITE_KEY: 'key' }),
    })

    expect(menus).toEqual([{ label: 'Main', links: [{ href: '/jobs', label: 'Jobs', newTab: false }], location: 'primary' }])
  })

  it('has no menus without a CMS, and when the read fails', async () => {
    expect(await siteMenus({ clientFor: () => null, read: async () => ({}) })).toEqual([])
    expect(
      await siteMenus({
        clientFor: () => clientOf(async () => Promise.reject(new Error('down'))),
        read: async () => ({ CMS_URL: 'https://cms.example', SITE_KEY: 'key' }),
      }),
    ).toEqual([])
  })
})
