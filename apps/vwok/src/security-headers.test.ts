import { describe, expect, it } from 'vitest'

import {
  contentSecurityPolicyReportOnly,
  SECURITY_HEADERS,
  withSecurityHeaders,
} from './security-headers'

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

const answer = (cmsUrl?: string) =>
  withSecurityHeaders(new Response('<p>hi</p>', { headers: { 'content-type': 'text/html' } }), cmsUrl)

describe('security headers on every answer (PJ-144) @S-401', () => {
  it('stops other sites framing a page and a browser guessing a type', () => {
    const response = answer()

    expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-type')).toBe('text/html')
  })

  it('also covers a redirect, whose own headers cannot be changed @S-401', () => {
    const redirect = Response.redirect('https://vanuatuwok.vu/jobs', 301)
    const response = withSecurityHeaders(redirect)

    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe('https://vanuatuwok.vu/jobs')
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) expect(response.headers.get(name)).toBe(value)
  })
})

describe('report-only Content-Security-Policy (PJ-151) @S-401', () => {
  const productionCms = 'https://mc-cms.labcat.workers.dev'

  it('sends the policy report-only and does not enforce it', () => {
    const response = answer(productionCms)

    expect(response.headers.get('content-security-policy-report-only')).toBe(
      contentSecurityPolicyReportOnly(productionCms),
    )
    expect(response.headers.get('content-security-policy')).toBeNull()
  })

  it('allows the site, its inline scripts and styles, Turnstile, the map embeds and the configured CMS media', () => {
    const policy = answer(productionCms).headers.get('content-security-policy-report-only') ?? ''
    const directives = directivesOf(policy)

    expect(directives['default-src']).toEqual(["'self'"])
    expect(directives['script-src']).toEqual(["'self'", "'unsafe-inline'", 'https://challenges.cloudflare.com'])
    expect(directives['style-src']).toEqual(["'self'", "'unsafe-inline'"])
    expect(directives['img-src']).toEqual(["'self'", 'data:', productionCms])
    expect(directives['media-src']).toEqual(["'self'", productionCms])
    expect(directives['frame-src']).toEqual([
      "'self'",
      'https://challenges.cloudflare.com',
      'https://www.openstreetmap.org',
      'https://www.google.com',
    ])
    expect(directives['connect-src']).toEqual(["'self'", 'https://challenges.cloudflare.com'])
    // Forms post same-origin; the view-as exit redirect to the CMS admin is not governed by form-action.
    expect(directives['form-action']).toEqual(["'self'"])
    expect(directives['object-src']).toEqual(["'none'"])
    expect(directives['base-uri']).toEqual(["'self'"])
    expect(directives['frame-ancestors']).toEqual(["'self'"])
  })

  it('uses the deployment CMS_URL origin, and omits it when unset', () => {
    const preview = 'https://feature-test-mc-cms.labcat.workers.dev'
    const previewDirectives = directivesOf(
      answer(`${preview}/some/path`).headers.get('content-security-policy-report-only') ?? '',
    )
    expect(previewDirectives['img-src']).toEqual(["'self'", 'data:', preview])
    expect(previewDirectives['media-src']).toEqual(["'self'", preview])

    const local = directivesOf(
      answer('http://127.0.0.1:9110').headers.get('content-security-policy-report-only') ?? '',
    )
    expect(local['img-src']).toEqual(["'self'", 'data:', 'http://127.0.0.1:9110'])

    const unset = directivesOf(answer().headers.get('content-security-policy-report-only') ?? '')
    expect(unset['img-src']).toEqual(["'self'", 'data:'])
    expect(unset['media-src']).toEqual(["'self'"])

    // A malformed CMS_URL must not widen the policy or break the header.
    const invalid = directivesOf(answer('not a url').headers.get('content-security-policy-report-only') ?? '')
    expect(invalid['img-src']).toEqual(["'self'", 'data:'])
  })

  it('has no reporting endpoint, because none is configured', () => {
    const policy = answer(productionCms).headers.get('content-security-policy-report-only') ?? ''

    expect(policy).not.toMatch(/\breport-uri\b/)
    expect(policy).not.toMatch(/\breport-to\b/)
  })

  it('is on a redirect too, whose own headers cannot be changed', () => {
    const response = withSecurityHeaders(Response.redirect('https://vanuatuwok.vu/jobs', 301), productionCms)

    expect(response.headers.get('content-security-policy-report-only')).toBe(
      contentSecurityPolicyReportOnly(productionCms),
    )
    expect(response.headers.get('content-security-policy')).toBeNull()
  })
})
