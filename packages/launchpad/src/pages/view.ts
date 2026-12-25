/**
 * A CMS page as the theme draws it. The site app loads the site once, resolves the request path
 * against its pages, and renders the page's blocks in the editor's order with the site's menus.
 *
 * Nothing here fetches in a template: `loadSite` returns the page (and the jobs, when the layout
 * asks for them) and `pageView` turns that into the plain data a page template draws.
 */
import { liveLegalKinds, withoutDeadLegalLinks, type LegalLinkKind } from '../legal/links'
import type { CmsClient } from '../cms/client'
import type { CmsCollectionSlug } from '../cms/types'
import type { SiteTenant } from '../tenant/types'
import { pageSegments, type PageSegment } from './blocks'
import { siteCollections, type SiteCollections } from './collections'
import { loadOrganisationDirectory, parseDirectoryFilters, type OrganisationDirectory } from '../organisations/directory'
import { loadLatestJobs, type LatestJobsResult } from './latest-jobs'
import { menuViews, type ContentMenu, type MenuView } from './menus'
import { pageTrail, resolveContentRoute, type ContentPage } from './pathing'
import { pageMetadata, type PageMetadata } from './seo'

/** The latest-jobs block's data: the jobs it shows, and the feed link when the site has one. */
export type LatestJobsView = LatestJobsResult & { rssHref?: string }

/** One crumb of a page's trail: the page, its title and its path. */
export type PageTrailEntry = { name: string; page: ContentPage; path: string }

export type LoadedPage = {
  /** Present only when the layout names the organisation directory block (PJ-38). */
  directory?: OrganisationDirectory
  latestJobs?: LatestJobsResult
  page: ContentPage
  /** `/`, `/about` … no trailing slash; the canonical link adds it. */
  path: string
  /** The layout split into what `RenderBlocks` draws and what needs the loaded jobs. */
  segments: PageSegment[]
  /** The page's own trail from the home page, for breadcrumbs (PJ-104). */
  trail: PageTrailEntry[]
}

export type PageView = {
  /** Present only when the layout names the organisation directory block. */
  directory?: OrganisationDirectory
  /** The blocks in the order the editor arranged them. */
  segments: PageSegment[]
  /** Present only when the layout names the latest-jobs block. */
  latestJobs?: LatestJobsView
  metadata: PageMetadata
  path: string
  page: ContentPage
  /** The page's trail from the home page, for the breadcrumb markup (PJ-104). */
  trail: PageTrailEntry[]
}

export type PageViewOptions = {
  /** Where the site's job feed lives. The latest-jobs block links it when set. */
  rssHref?: string
  tenant: SiteTenant
}

/** The view a page template draws from a loaded page. */
export const pageView = (loaded: LoadedPage, { rssHref, tenant }: PageViewOptions): PageView => {
  const latestJobs = loaded.latestJobs
    ? { ...loaded.latestJobs, ...(rssHref ? { rssHref } : {}) }
    : undefined

  return {
    ...(loaded.directory ? { directory: loaded.directory } : {}),
    ...(latestJobs ? { latestJobs } : {}),
    metadata: pageMetadata(loaded.page, tenant),
    page: loaded.page,
    path: loaded.path,
    segments: loaded.segments,
    trail: loaded.trail,
  }
}

export type LoadSiteOptions = {
  cms: Pick<CmsClient, 'find' | 'findAll'>
  /** The site's resolved collection slugs (PJ-80), when its CMS renames any of them. */
  collections?: Partial<SiteCollections>
  /** The latest-jobs block's slug, when the site registered it under another one. */
  latestJobsSlug?: string
  /** Tenant locale, for the pages and the jobs the block shows. */
  locale?: string
  /** Path of the request, e.g. `/about/team`. Query and trailing slash are ignored. */
  pathname: string
  /** The request's query string: the organisation directory's type and size filters. */
  searchParams?: Pick<URLSearchParams, 'get'>
  tenant: SiteTenant
}

export type SiteContent =
  | { kind: 'not-found'; legal: LegalLinkKind[]; menus: MenuView[] }
  | ({ kind: 'page'; legal: LegalLinkKind[]; menus: MenuView[] } & LoadedPage)

/**
 * The whole site read for one request: the menus, the page the path names, and the jobs when its
 * layout asks for them. Pages and menus come from one load, so a menu item's href is the page's
 * current path and the request makes one read of each collection.
 */
export const loadSite = async ({
  cms,
  collections,
  latestJobsSlug,
  locale,
  pathname,
  searchParams,
  tenant,
}: LoadSiteOptions): Promise<SiteContent> => {
  const slugs = siteCollections(collections)
  const query = { depth: 1, ...(locale ? { locale } : {}), sort: 'title' }
  const [pageDocs, menuDocs] = await Promise.all([
    cms.findAll(slugs.pages as CmsCollectionSlug, query),
    cms.findAll(slugs.menus as CmsCollectionSlug, query),
  ])

  const pages = pageDocs as unknown as ContentPage[]
  const legal = liveLegalKinds(pages)
  const menus = withoutDeadLegalLinks(menuViews(menuDocs as unknown as ContentMenu[], pages), legal)
  const route = resolveContentRoute(pages, pathname)
  if (route.kind !== 'page') return { kind: 'not-found', legal, menus }

  const { page, path } = route
  const segments = pageSegments(page.layout, latestJobsSlug)
  const latestJobsBlock = segments.find((segment) => segment.kind === 'latest-jobs')
  const directoryBlock = segments.find((segment) => segment.kind === 'organisation-directory')

  const [latestJobs, directory] = await Promise.all([
    latestJobsBlock?.kind === 'latest-jobs'
      ? loadLatestJobs({ cms, collection: slugs.jobs, limit: latestJobsBlock.block.limit, tenant })
      : undefined,
    directoryBlock
      ? loadOrganisationDirectory({
          cms,
          collections: { jobs: slugs.jobs, organisations: slugs.organisations },
          filters: parseDirectoryFilters(searchParams),
          tenant,
        })
      : undefined,
  ])

  return {
    kind: 'page',
    legal,
    ...(directory ? { directory } : {}),
    ...(latestJobs ? { latestJobs } : {}),
    menus,
    page,
    path,
    segments,
    trail: pageTrail(page, pages),
  }
}
