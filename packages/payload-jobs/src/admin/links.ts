/**
 * Admin URLs for the dashboard's and help page's links, built from the host's own admin route.
 * Every path goes through `adminBase` so a host that mounts the admin elsewhere (or renames a
 * collection, PJ-80) keeps working without the links hard-coding `admin` or a slug.
 */
const adminBase = (adminRoute: string): string => `/${adminRoute.replace(/^\/+|\/+$/g, '')}`

export const adminCollectionPath = (
  adminRoute: string,
  slug: string,
  id?: number | string,
): string => {
  const base = `${adminBase(adminRoute)}/collections/${slug}`

  return id === undefined ? base : `${base}/${encodeURIComponent(String(id))}`
}

/** URL of a custom admin view (`admin.components.views`), e.g. `/admin/help` or `/admin/reports`. */
export const adminViewPath = (adminRoute: string, viewPath: string): string =>
  `${adminBase(adminRoute)}${viewPath.startsWith('/') ? viewPath : `/${viewPath}`}`

/**
 * URL of the reports add-on's page. The path is the view path the reports plugin registers
 * (`REPORTS_VIEW_PATH` in `@mission-control/payload-jobs-reports`), kept here so `payload-jobs`
 * never imports the add-on it optionally hosts.
 */
export const reportsPath = (adminRoute: string): string => adminViewPath(adminRoute, '/reports')
