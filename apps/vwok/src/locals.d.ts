/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /**
     * The request named a retired page (PJ-42). Middleware sets it; the catch-all page answers
     * 410 so the status and the rendered page always agree.
     */
    legacyGone?: boolean
    /** A listing route's data for `pages/listing-view.astro`, which draws it (PJ-141). */
    listingView?: import('./listing-response').ListingViewState
    /** Loads the site-wide header banner for the theme's layout (S-003). Middleware sets it. */
    /** Loads the footer text, tagline and language from site settings (PJ-141). Middleware sets it. */
    siteSettings?: import('@mission-control/launchpad/cms').SiteSettingsLoader
    /** Loads the site's menus for a page that draws none of its own (PJ-141). Middleware sets it. */
    siteMenus?: () => Promise<import('@mission-control/launchpad/pages').MenuView[]>
    /** Which of the privacy and terms pages are published, for the footer (PJ-145). Middleware sets it. */
    siteLegal?: () => Promise<import('@mission-control/launchpad/legal').LegalLinkKind[]>
    headerBanner?: () => Promise<import('@mission-control/rocketship-payload/types').BannerBlock | null>
  }
}
