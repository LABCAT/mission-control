import { describe, expect, it, vi } from 'vitest'

import { FORM_POST_MAX_BYTES, formResult, safeReturnPath, submitForm } from './contact-form'

const env = { CMS_URL: 'https://cms.test/', SITE_KEY: 'sk_site' }

const post = (fields: Record<string, string>) =>
  new Request('https://vanuatuwok.vu/forms/submit', { body: new URLSearchParams(fields), method: 'POST' })

const answer = (status: number, body: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }))

const contact = {
  form: '7',
  'your-email': 'jo@example.com',
  'your-name': 'Jo',
  message: 'Hello',
  _return: '/contact',
}

describe('the contact form posts through the site @S-005 @S-112', () => {
  it('forwards the answers with the site key and the visitor’s IP, then confirms', async () => {
    const doFetch = answer(200, { ok: true })
    const response = await submitForm({
      clientIp: '203.0.113.7',
      doFetch,
      env,
      request: post({ ...contact, 'cf-turnstile-response': 'tok', 'rp-website': '' }),
    })

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/contact?form=sent')
    expect(response.headers.get('cache-control')).toBe('no-store')

    const [url, init] = doFetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://cms.test/api/tenants/vwok/forms/submit')
    expect(init.headers).toMatchObject({ 'x-end-user-ip': '203.0.113.7', 'x-site-key': 'sk_site' })

    const body = JSON.parse(String(init.body))
    expect(body).toMatchObject({ form: '7', turnstileToken: 'tok' })
    // Answers only: the route's own fields never become form answers.
    expect(body.values).toEqual({ message: 'Hello', 'your-email': 'jo@example.com', 'your-name': 'Jo' })
  })

  it('does not take the tenant from the visitor', async () => {
    const doFetch = answer(200, { ok: true })
    await submitForm({ doFetch, env, request: post({ ...contact, tenant: '99' }) })

    const [url] = doFetch.mock.calls[0] as unknown as [string]
    expect(url).toContain('/api/tenants/vwok/')
  })

  it('shows a validation refusal and keeps the visitor on the page', async () => {
    const response = await submitForm({
      doFetch: answer(400, { error: { code: 'invalid_values', message: 'Your name is required' } }),
      env,
      request: post(contact),
    })

    expect(response.headers.get('location')).toBe('/contact?form=error&reason=invalid&detail=400-invalid_values')
  })

  it('says the site is unavailable when the CMS is not configured or does not answer', async () => {
    const unconfigured = await submitForm({ env: {}, request: post(contact) })
    expect(unconfigured.headers.get('location')).toBe('/contact?form=error&reason=unavailable&detail=unconfigured')

    const down = await submitForm({
      doFetch: vi.fn(async () => {
        throw new Error('offline')
      }),
      env,
      request: post(contact),
    })
    expect(down.headers.get('location')).toBe('/contact?form=error&reason=unavailable&detail=network')
  })

  it('returns to the page the form was on, and never to another site', async () => {
    const doFetch = answer(200, { ok: true })
    const own = await submitForm({ doFetch, env, request: post({ ...contact, _return: '/about/contact' }) })
    expect(own.headers.get('location')).toBe('/about/contact?form=sent')

    for (const hostile of ['https://evil.example/x', '//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
      expect(safeReturnPath(hostile)).toBe('/contact')
    }
    expect(safeReturnPath('/jobs?x=1')).toBe('/jobs')
  })

  it('answers a body that is not a form without calling the CMS', async () => {
    const doFetch = answer(200, { ok: true })
    const response = await submitForm({
      doFetch,
      env,
      request: new Request('https://vanuatuwok.vu/forms/submit', {
        body: '{"not":"a form"}',
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      }),
    })

    expect(response.status).toBe(303)
    expect(doFetch).not.toHaveBeenCalled()
  })
})

describe('the contact form is protected @S-135 @S-112', () => {
  it('refuses a post that declares more than the cap without reading or forwarding it (PJ-144) @S-401', async () => {
    const doFetch = answer(200, { ok: true })
    const request = new Request('https://vanuatuwok.vu/forms/submit', {
      body: new URLSearchParams(contact),
      headers: { 'content-length': String(FORM_POST_MAX_BYTES + 1) },
      method: 'POST',
    })
    const response = await submitForm({ doFetch, env, request })

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toContain('form=error&reason=invalid')
    expect(doFetch).not.toHaveBeenCalled()
  })

  it('a filled honeypot looks like success and sends nothing', async () => {
    const doFetch = answer(200, { ok: true })
    const response = await submitForm({
      doFetch,
      env,
      request: post({ ...contact, 'rp-website': 'https://spam.example' }),
    })

    expect(response.headers.get('location')).toBe('/contact?form=sent')
    expect(doFetch).not.toHaveBeenCalled()
  })

  it('passes the Turnstile token to the CMS, which refuses a failed one', async () => {
    const doFetch = answer(400, { error: { code: 'turnstile_failed', message: 'x' } })
    const response = await submitForm({ doFetch, env, request: post({ ...contact, 'cf-turnstile-response': 'bad' }) })

    expect(JSON.parse(String((doFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)).turnstileToken).toBe('bad')
    expect(response.headers.get('location')).toBe('/contact?form=error&reason=verification&detail=400-turnstile_failed')
  })

  it('tells a visitor over the rate limit to wait', async () => {
    const response = await submitForm({
      doFetch: answer(429, { error: { code: 'too_many_requests', message: 'x' } }),
      env,
      request: post(contact),
    })

    expect(response.headers.get('location')).toBe('/contact?form=error&reason=rate-limited&detail=429-too_many_requests')
  })

  it('shows only fixed wording, whatever the query says', () => {
    expect(formResult(new URLSearchParams('form=sent')).status).toBe('sent')
    expect(formResult(new URLSearchParams('form=error&reason=verification')).error).toMatch(/verification/)
    expect(formResult(new URLSearchParams('form=error&reason=<script>')).error).toMatch(/could not send/)
    expect(formResult(new URLSearchParams('form=error&reason=constructor')).error).toMatch(/could not send/)
    expect(formResult(new URLSearchParams('')).status).toBeUndefined()
  })
})
