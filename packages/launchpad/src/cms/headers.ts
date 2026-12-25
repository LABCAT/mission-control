/**
 * Cache lifetimes agreed for the job sites (PJ-41, decision of 19 Nov).
 *
 * The edge holds HTML for seven days because the per-tenant content version in the cache key is
 * what invalidates it: a CMS write bumps the version, so every data centre misses at once. A
 * browser cannot be purged, so HTML carries a short browser max-age instead. The browser header
 * carries no `s-maxage`: a CDN rule in front of the Worker would otherwise hold the page for days
 * under its URL and outlive the content version.
 */

export const HTML_EDGE_TTL_SECONDS = 7 * 24 * 60 * 60

/**
 * A page whose content depends on the clock, not only on a write (a job's expiry date decides
 * whether it is shown), sets this header. No write happens when a job expires, so nothing bumps
 * the content version, and the edge holds such a page for the short fallback TTL instead of seven
 * days. PJ-52 (#154) can stop setting it once the expiry job bumps the content version.
 */
export const TIME_DERIVED_HEADER = 'x-mc-time-derived'

/** The browser revalidates this often; it re-renders under a new version long before this. */
export const HTML_BROWSER_MAX_AGE_SECONDS = 60

/** Content hashes change with the bytes, so a hashed asset is safe to hold for a year. */
export const IMMUTABLE_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable'

/** R2 media keeps its key for a year; a replaced image gets a new key. */
export const MEDIA_CACHE_CONTROL = 'public, max-age=31536000'

/** Health checks, account pages and forms must never be held by anything. */
export const NO_STORE_CACHE_CONTROL = 'no-store'

/**
 * The `Cache-Control` an edge cache entry is stored with, and the one a page answers a browser
 * with when the two differ. Only the short `max-age` ever leaves the Worker.
 */
export const htmlCacheControl = (
  edgeTtl: number,
  browserMaxAge: number = HTML_BROWSER_MAX_AGE_SECONDS,
): { browser: string; edge: string } => ({
  browser: `public, max-age=${Math.floor(browserMaxAge)}`,
  edge: `public, max-age=${Math.floor(edgeTtl)}`,
})
