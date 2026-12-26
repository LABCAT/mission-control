/**
 * Headers every answer carries (PJ-144, PJ-151): no other site may frame a page (the account forms
 * and their buttons would be open to clickjacking), a browser must not guess a type for a file,
 * and the Content-Security-Policy goes out in report-only mode first so violations can be checked
 * before it is enforced.
 */
/** The production CMS origin (docs/INFRA.md): CMS media and the view-as exit redirect. */
const CMS_ORIGIN = 'https://mc-cms.labcat.workers.dev'

/**
 * The policy as an inventory of what the site loads:
 * - scripts: Astro's hashed modules are `'self'`; inline `is:inline` scripts need
 *   `'unsafe-inline'` until a nonce or hash can be applied, and Turnstile loads its widget from
 *   challenges.cloudflare.com.
 * - styles: Astro inlines CSS (`inlineStylesheets: 'always'`) and the layout sets a `style`
 *   attribute, so inline styles are allowed.
 * - images/media: same-origin assets plus CMS media on the CMS origin (`data:` for inline images).
 * - frames: Turnstile, the OpenStreetMap embed and the Google Maps embed.
 * - connections: same-origin `/api/me`, the saved-jobs call, the view beacon and Turnstile.
 * - forms: same-origin posts, plus the view-as exit redirect to the CMS admin.
 */
export const CONTENT_SECURITY_POLICY_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data: ${CMS_ORIGIN}`,
  "font-src 'self'",
  "connect-src 'self' https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com https://www.openstreetmap.org https://www.google.com",
  `media-src 'self' ${CMS_ORIGIN}`,
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self' ${CMS_ORIGIN}`,
  "frame-ancestors 'self'",
].join('; ')

export const SECURITY_HEADERS = {
  'content-security-policy-report-only': CONTENT_SECURITY_POLICY_REPORT_ONLY,
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
} as const

/** The same response with the security headers, rebuilt when its own headers are immutable (a redirect). */
export const withSecurityHeaders = (response: Response): Response => {
  try {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.headers.set(name, value)

    return response
  } catch {
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value)

    return new Response(response.body, { headers, status: response.status, statusText: response.statusText })
  }
}
