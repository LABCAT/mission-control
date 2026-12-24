import { isSuperAdmin, type MissionControlUser } from '../access'
import { HELP_VIEW_PATH, helpSectionID, helpSections, type HelpSlugs } from './help-content'
import { adminCollectionPath, adminViewPath, reportsPath } from './links'
import { isSiteManager } from './nav'

export { HELP_VIEW_PATH }
export * from './help-content'

export type HelpAccessUser = MissionControlUser

/** Who may read the how-to: a site manager of any tenant, or a super admin. Nobody else. */
export const canViewHelp = (user: HelpAccessUser | null | undefined): boolean =>
  Boolean(user) && (isSuperAdmin(user) || isSiteManager(user))

export type HelpLink = { href: string; label: string }

export type HelpSectionView = {
  id: string
  intro: string
  links: HelpLink[]
  /** Screenshot alt text and file name (empty while a capture is owed), or null for none. */
  screenshot: { alt: string; src: string } | null
  steps: string[]
  tip?: string
  title: string
}

type HelpConfig = {
  admin?: { components?: { views?: Record<string, unknown> } }
  custom?: unknown
  routes?: { admin?: string }
}

/** The plugin's resolved slugs as recorded on `config.custom` (PJ-80), plus host collections. */
export const helpSlugsFor = (config: HelpConfig): Partial<HelpSlugs> => {
  const custom = config.custom as
    | undefined
    | {
        payloadJobs?: {
          slugs?: Partial<HelpSlugs>
        }
      }

  return { ...custom?.payloadJobs?.slugs }
}

/**
 * Sections ready to render: titles anchored, collection links built from the resolved slugs and
 * the host's admin route, and the Reports guide pointing at the reports add-on's own view.
 * A link to a collection the host does not have is dropped rather than pointing at a 404 admin
 * route the manager cannot use — except the view links (reports/help), which always exist when
 * their plugin is on.
 */
export const helpSectionsFor = (
  config: HelpConfig,
  knownCollections?: readonly string[],
): HelpSectionView[] => {
  const adminRoute = config.routes?.admin ?? 'admin'
  const slugs = helpSlugsFor(config)
  const known = knownCollections ? new Set(knownCollections) : null
  // The Reports link only exists where the reports add-on registered its view.
  const hasReportsView = Boolean(config.admin?.components?.views?.reports)

  return helpSections(slugs).map((entry) => ({
    id: helpSectionID(entry.title),
    intro: entry.intro,
    links: entry.links.flatMap((link): HelpLink[] => {
      if (link.label === 'Reports') return hasReportsView ? [{ href: reportsPath(adminRoute), label: link.label }] : []
      if (!link.slug) return []
      if (known && !known.has(link.slug)) return []

      return [{ href: adminCollectionPath(adminRoute, link.slug), label: link.label }]
    }),
    screenshot: entry.screenshot?.alt ? { alt: entry.screenshot.alt, src: entry.screenshot.src } : null,
    steps: entry.steps,
    tip: entry.tip,
    title: entry.title,
  }))
}

/** URL of the help page itself, from the host's admin route. */
export const helpPath = (adminRoute: string): string => adminViewPath(adminRoute, HELP_VIEW_PATH)
