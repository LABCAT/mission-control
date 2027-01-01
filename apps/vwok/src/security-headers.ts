/**
 * Headers every answer carries (PJ-144, PJ-151): no other site may frame a page (the account forms
 * and their buttons would be open to clickjacking), a browser must not guess a type for a file,
 * and the Content-Security-Policy goes out in report-only mode first so violations can be checked
 * before it is enforced.
 */

/** The deployment's CMS origin, from CMS_URL (production, preview and local runs differ). */
export const cmsOrigin = (cmsUrl?: string): string | undefined => {
  const value = cmsUrl?.trim()
  if (!value) return undefined
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

/**
 * The policy as an inventory of what the site loads:
 * - scripts: Astro's hashed modules are `'self'`; inline `is:inline` scripts need
 *   `'unsafe-inline'` until a nonce or hash can be applied, and Turnstile loads its widget from
 *   challenges.cloudflare.com.
 * - styles: Astro inlines CSS (`inlineStylesheets: 'always'`) and the layout sets a `style`
 *   attribute, so inline styles are allowed.
 * - images/media: same-origin assets plus CMS media on the deployment's CMS origin (`data:` for
 *   inline images). The CMS origin comes from CMS_URL and is left out when unset.
 * - frames: Turnstile, the OpenStreetMap embed and the Google Maps embed.
 * - connections: same-origin `/api/me`, the saved-jobs call, the view beacon and Turnstile.
 * - forms: the site only; the view-as exit form posts same-origin, and its 303 to the CMS admin
 *   is a navigation, which form-action does not govern.
 */
export const contentSecurityPolicyReportOnly = (cmsUrl?: string): string => {
  const cms = cmsOrigin(cmsUrl)
  const mediaSource = `'self'${cms ? ` ${cms}` : ''}`

  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data:${cms ? ` ${cms}` : ''}`,
    "font-src 'self'",
    "connect-src 'self' https://challenges.cloudflare.com",
    "frame-src 'self' https://challenges.cloudflare.com https://www.openstreetmap.org https://www.google.com",
    `media-src ${mediaSource}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ')
}

export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
} as const

/** The same response with the security headers, rebuilt when its own headers are immutable (a redirect). */
export const withSecurityHeaders = (response: Response, cmsUrl?: string): Response => {
  const headersToSet: Record<string, string> = {
    ...SECURITY_HEADERS,
    'content-security-policy-report-only': contentSecurityPolicyReportOnly(cmsUrl),
  }

  try {
    for (const [name, value] of Object.entries(headersToSet)) response.headers.set(name, value)

    return response
  } catch {
    const headers = new Headers(response.headers)
    for (const [name, value] of Object.entries(headersToSet)) headers.set(name, value)

    return new Response(response.body, { headers, status: response.status, statusText: response.statusText })
  }
}
