import { describe, expect, it } from 'vitest'

import { CONTENT_SECURITY_POLICY_REPORT_ONLY, SECURITY_HEADERS, withSecurityHeaders } from './security-headers'

const directivesOf = (policy: string): Record<string, string[]> =>
  Object.fromEntries(
    policy
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [name, ...values] = part.split(/\s+/)
        return [name, values]
      }),
  )

const answer = () => withSecurityHeaders(new Response('<p>hi</p>', { headers: { 'content-type': 'text/html' } }))

describe('security headers on every answer (PJ-144) @S-401', () => {
  it('stops other sites framing a page and a browser guessing a type', () => {
    const response = withSecurityHeaders(new Response('<p>hi</p>', { headers: { 'content-type': 'text/html' } }))

    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-type')).toBe('text/html')
  })

  it('also covers a redirect, whose own headers cannot be changed', () => {
    const redirect = Response.redirect('https://vanuatuwok.vu/jobs', 301)
    const response = withSecurityHeaders(redirect)

    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe('https://vanuatuwok.vu/jobs')
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(response.headers.get(name)).toBe(value)
  })
})

describe('report-only Content-Security-Policy (PJ-151) @S-401', () => {
  it('sends the policy report-only and does not enforce it', () => {
    const response = answer()

    expect(response.headers.get('content-security-policy-report-only')).toBe(CONTENT_SECURITY_POLICY_REPORT_ONLY)
    expect(response.headers.get('content-security-policy')).toBeNull()
  })

  it('allows the site, its inline scripts and styles, Turnstile, the map embeds and CMS media', () => {
    const policy = answer().headers.get('content-security-policy-report-only') ?? ''
    const directives = directivesOf(policy)

    expect(directives['default-src']).toEqual(["'self'"])
    expect(directives['script-src']).toEqual(["'self'", "'unsafe-inline'", 'https://challenges.cloudflare.com'])
    expect(directives['style-src']).toEqual(["'self'", "'unsafe-inline'"])
    expect(directives['img-src']).toEqual(["'self'", 'data:', 'https://mc-cms.labcat.workers.dev'])
    expect(directives['media-src']).toEqual(["'self'", 'https://mc-cms.labcat.workers.dev'])
    expect(directives['frame-src']).toEqual([
      "'self'",
      'https://challenges.cloudflare.com',
      'https://www.openstreetmap.org',
      'https://www.google.com',
    ])
    expect(directives['connect-src']).toEqual(["'self'", 'https://challenges.cloudflare.com'])
    expect(directives['form-action']).toEqual(["'self'", 'https://mc-cms.labcat.workers.dev'])
    expect(directives['object-src']).toEqual(["'none'"])
    expect(directives['base-uri']).toEqual(["'self'"])
    expect(directives['frame-ancestors']).toEqual(["'self'"])
  })

  it('has no reporting endpoint, because none is configured', () => {
    const policy = answer().headers.get('content-security-policy-report-only') ?? ''

    expect(policy).not.toMatch(/\breport-uri\b/)
    expect(policy).not.toMatch(/\breport-to\b/)
  })

  it('is on a redirect too, whose own headers cannot be changed', () => {
    const response = withSecurityHeaders(Response.redirect('https://vanuatuwok.vu/jobs', 301))

    expect(response.headers.get('content-security-policy-report-only')).toBe(CONTENT_SECURITY_POLICY_REPORT_ONLY)
    expect(response.headers.get('content-security-policy')).toBeNull()
  })
})
