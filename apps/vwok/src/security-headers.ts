/**
 * Headers every answer carries (PJ-144): no other site may frame a page (the account forms and
 * their buttons would be open to clickjacking), and a browser must not guess a type for a file.
 * Both are safe for every route here; a full Content-Security-Policy is a separate decision
 * because pages carry inline scripts.
 */
export const SECURITY_HEADERS = {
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
