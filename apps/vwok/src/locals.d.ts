/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /**
     * The request named a retired page (PJ-42). Middleware sets it; the catch-all page answers
     * 410 so the status and the rendered page always agree.
     */
    legacyGone?: boolean
    /** Loads the site-wide header banner for the theme's layout (S-003). Middleware sets it. */
    headerBanner?: () => Promise<import('@mission-control/rocketship-payload/types').BannerBlock | null>
  }
}
