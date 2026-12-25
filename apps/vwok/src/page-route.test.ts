import { describe, expect, it } from 'vitest'

import type { CmsClient } from '@mission-control/launchpad/cms'

import { pageRoute } from './page-route'

const pages = [
  { id: 1, layout: [{ blockType: 'hero', heading: 'FIND A JOB IN VANUATU' }], role: 'home', title: 'Home' },
  { id: 2, parent: 1, slug: 'about', title: 'About us', layout: [{ blockType: 'rich-text' }] },
  { id: 3, parent: 2, slug: 'team', title: 'Our team', layout: [] },
]

const menus = [
  {
    id: 1,
    items: [{ label: 'About us', linkType: 'page', page: 2 }],
    location: 'primary',
    name: 'Main',
  },
]

const cms = {
  findAll: async (collection: string) => (collection === 'pages' ? pages : menus) as never,
  find: async () => ({ docs: [], totalDocs: 0 }) as never,
} as unknown as CmsClient

describe('page route', () => {
  it('renders the home page at / by its role, whatever its slug @S-290', async () => {
    const route = await pageRoute({ cms, pathname: '/' })

    expect(route.kind).toBe('page')
    if (route.kind !== 'page') return
    expect(route.view.page.title).toBe('Home')
    expect(route.view.segments).toHaveLength(1)
  })

  it('links the job feed from the latest-jobs block @S-402', async () => {
    const home = [{ id: 1, layout: [{ blockType: 'latest-jobs' }], role: 'home', title: 'Home' }]
    const own = {
      findAll: async (collection: string) => (collection === 'pages' ? home : []) as never,
      find: async () => ({ docs: [], totalDocs: 0 }) as never,
    } as unknown as CmsClient
    const route = await pageRoute({ cms: own, pathname: '/' })

    expect(route.kind).toBe('page')
    if (route.kind !== 'page') return
    expect(route.view.latestJobs?.rssHref).toBe('/feed/jobs.xml')
  })

  it('renders a nested page at /<parent>/<slug> @S-291', async () => {
    const route = await pageRoute({ cms, pathname: '/about/team' })

    expect(route.kind).toBe('page')
    if (route.kind !== 'page') return
    expect(route.view.path).toBe('/about/team')
    expect(route.view.page.title).toBe('Our team')
    expect(route.menus[0]?.links).toEqual([{ href: '/about', label: 'About us', newTab: false }])
  })

  it('renders each of the five content pages with its own CMS blocks @S-004', async () => {
    const slugs = ['about', 'for-employers', 'organisations', 'volunteering', 'terms']
    const content = [
      { id: 1, layout: [{ blockType: 'hero', heading: 'Home' }], role: 'home', title: 'Home' },
      ...slugs.map((slug, index) => ({
        id: 10 + index,
        layout: [{ blockType: 'rich-text', heading: `Heading of ${slug}` }],
        slug,
        title: `Title of ${slug}`,
      })),
    ]
    const own = {
      findAll: async (collection: string) => (collection === 'pages' ? content : []) as never,
      find: async () => ({ docs: [], totalDocs: 0 }) as never,
    } as unknown as CmsClient

    for (const slug of slugs) {
      const route = await pageRoute({ cms: own, pathname: `/${slug}` })

      expect(route.kind).toBe('page')
      if (route.kind !== 'page') return
      expect(route.view.page.title).toBe(`Title of ${slug}`)
      expect(route.view.segments).toEqual([
        { blocks: [{ blockType: 'rich-text', heading: `Heading of ${slug}` }], kind: 'blocks' },
      ])
    }
  })

  it('is a 404 for an unknown path, and still carries the menus @S-292', async () => {
    const route = await pageRoute({ cms, pathname: '/missing' })

    expect(route.kind).toBe('not-found')
    if (route.kind !== 'not-found') return
    expect(route.menus).toHaveLength(1)
  })

  it('serves only / from the shell when the CMS is not configured @S-290', async () => {
    expect(await pageRoute({ cms: null, pathname: '/' })).toEqual({ kind: 'shell' })
    expect(await pageRoute({ cms: null, pathname: '/about' })).toEqual({ kind: 'not-found', menus: [] })
  })
})

