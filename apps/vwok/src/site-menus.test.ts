import { describe, expect, it, vi } from 'vitest'

import { siteLegal, siteMenus } from './site-menus'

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

describe('siteLegal @S-310', () => {
  const read = async () => ({ CMS_URL: 'https://cms.example', SITE_KEY: 'key' })
  const pagesDocs = [
    { id: 1, role: 'home', title: 'Home' },
    { _status: 'draft', id: 2, parent: 1, slug: 'privacy', title: 'Privacy' },
    { _status: 'published', id: 3, parent: 1, slug: 'terms', title: 'Terms' },
  ]

  it('names only the legal pages that are published', async () => {
    const kinds = await siteLegal({
      clientFor: () => clientOf(async (collection) => (collection === 'pages' ? pagesDocs : [])),
      read,
    })

    expect(kinds).toEqual(['terms'])
  })

  it('names none without a CMS, and when the read fails', async () => {
    expect(await siteLegal({ clientFor: () => null, read: async () => ({}) })).toEqual([])
    expect(await siteLegal({ clientFor: () => clientOf(async () => Promise.reject(new Error('down'))), read })).toEqual([])
  })
})
