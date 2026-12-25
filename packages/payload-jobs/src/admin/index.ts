import type { SiteManagerNavOptions } from './nav'

export * from './dashboard'
export { GLOBAL_VIEW_REDIRECT_COMPONENT_PATH, docIDForDatabase, redirectPropNames, withGlobalViewRedirectFix } from './global-view-redirect'
export * from './help'
export * from './links'
export * from './nav'

/**
 * What a host sets on `siteManagerAdmin`: the allow-list overrides. The resolved slugs come
 * from the plugin's own options (PJ-80), so a host never repeats them here.
 */
export type SiteManagerAdminOptions = Pick<SiteManagerNavOptions, 'collections' | 'globals'>

/** The package name the admin import map resolves components from. */
export const PACKAGE_NAME = '@mission-control/payload-jobs'

/** Import-map path for the site manager dashboard (PJ-30). */
export const DASHBOARD_COMPONENT_PATH = `${PACKAGE_NAME}/rsc#SiteManagerDashboard`

/** Import-map path for the site manager's Approve button on the job screen (PJ-32). */
export const APPROVE_JOB_BUTTON_COMPONENT_PATH = `${PACKAGE_NAME}/client#ApproveJobButton`
export const REJECT_JOB_BUTTON_COMPONENT_PATH = `${PACKAGE_NAME}/client#RejectJobButton`
/** Import-map path for "Invoice organisation" on the job screen: a site manager's post is billed (S-046). */
export const INVOICE_JOB_BUTTON_COMPONENT_PATH = `${PACKAGE_NAME}/client#InvoiceJobButton`

/** Import-map path for the "View as this user" button on the user screen (PJ-119). */
export const VIEW_AS_BUTTON_COMPONENT_PATH = `${PACKAGE_NAME}/client#ViewAsUserButton`

/** Import-map path for the site manager how-to view (PJ-113). */
export const HELP_VIEW_COMPONENT_PATH = `${PACKAGE_NAME}/rsc#HelpView`

/** Import-map path for the "Help" nav link (PJ-113), shown after the collection links. */
export const HELP_NAV_LINK_COMPONENT_PATH = `${PACKAGE_NAME}/rsc#HelpNavLink`
