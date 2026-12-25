import { describe, expect, it } from 'vitest'

import { SECURITY_HEADERS, withSecurityHeaders } from './security-headers'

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
