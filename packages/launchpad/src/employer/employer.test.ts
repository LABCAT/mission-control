import { describe, expect, it, vi } from 'vitest'

import {
  acceptOrganisationInvite,
  requestEmployerSignup,
  respondToJoinRequest,
  type OrganisationKind,
} from './index'
import type { SignInClient } from '../sign-in'

const client = (response: { body?: unknown; status?: number }, spy = vi.fn()): SignInClient => ({
  cmsUrl: 'https://cms.example/',
  fetch: (async (...args: unknown[]) => {
    spy(...args)

    return Response.json(response.body ?? {}, { status: response.status ?? 200 })
  }) as typeof fetch,
  siteKey: 'sk_test',
  tenantSlug: 'vwok',
})

const signup = {
  email: 'ada@example.test',
  kind: 'agency' as OrganisationKind,
  organisationName: 'Ada Recruits',
  turnstileToken: 'tok',
}

describe('employer sign-up client @S-025', () => {
  it('posts the form to the tenant endpoint with the site key and the visitor address', async () => {
    const spy = vi.fn()
    const result = await requestEmployerSignup(client({ status: 202 }, spy), {
      ...signup,
      ip: '203.0.113.9',
      keepSignedIn: true,
      returnTo: '/account',
    })

    expect(result).toEqual({ ok: true })
    const [url, init] = spy.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/employer-signup')
    expect(init.headers).toMatchObject({ 'x-end-user-ip': '203.0.113.9', 'x-site-key': 'sk_test' })
    expect(JSON.parse(init.body as string)).toMatchObject({
      email: 'ada@example.test',
      keepSignedIn: true,
      kind: 'agency',
      organisationName: 'Ada Recruits',
      returnTo: '/account',
      turnstileToken: 'tok',
    })
  })

  it('forwards the bot trap and drops a hostile return path', async () => {
    const spy = vi.fn()
    await requestEmployerSignup(client({ status: 202 }, spy), { ...signup, honeypot: 'spam', returnTo: 'https://evil.example' })

    const body = JSON.parse((spy.mock.calls[0]![1] as RequestInit).body as string)
    expect(body['rp-website']).toBe('spam')
    expect(body.returnTo).toBeUndefined()
  })

  it('names the refusals a person can act on, and calls the rest unavailable', async () => {
    expect(await requestEmployerSignup(client({ status: 429 }), signup)).toEqual({ error: 'rate_limited' })
    expect(
      await requestEmployerSignup(client({ body: { error: { code: 'turnstile_failed' } }, status: 400 }), signup),
    ).toEqual({ error: 'turnstile_failed' })
    expect(
      await requestEmployerSignup(client({ body: { error: { code: 'disposable_email' } }, status: 400 }), signup),
    ).toEqual({ error: 'disposable_email' })
    expect(await requestEmployerSignup(client({ body: { error: { code: 'invalid_request' } }, status: 400 }), signup)).toEqual({
      error: 'invalid_request',
    })
    expect(await requestEmployerSignup(client({ status: 500 }), signup)).toEqual({ error: 'unavailable' })
  })
})

describe('organisation invite client @S-060', () => {
  it('returns the session the CMS signs the invitee into', async () => {
    const spy = vi.fn()
    const result = await acceptOrganisationInvite(
      client({ body: { expiresIn: 86_400, token: 'jwt' }, status: 200 }, spy),
      { password: 'correct horse', token: 'abc' },
    )

    expect(result).toEqual({ expiresIn: 86_400, ok: true, token: 'jwt' })
    const [url, init] = spy.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/organisation/invites/accept')
    expect(JSON.parse(init.body as string)).toEqual({ password: 'correct horse', token: 'abc' })
  })

  it('maps the CMS refusals, and treats a malformed success as unavailable', async () => {
    for (const code of ['invalid_token', 'invalid_password', 'account_unavailable', 'members_disabled'] as const) {
      expect(
        await acceptOrganisationInvite(client({ body: { error: { code } }, status: 400 }), { token: 'abc' }),
      ).toEqual({ error: code })
    }
    expect(await acceptOrganisationInvite(client({ status: 429 }), { token: 'abc' })).toEqual({ error: 'rate_limited' })
    expect(await acceptOrganisationInvite(client({ body: {}, status: 200 }), { token: 'abc' })).toEqual({
      error: 'unavailable',
    })
  })
})

describe('join request client @S-063', () => {
  it('sends the decision and the token', async () => {
    const spy = vi.fn()
    const result = await respondToJoinRequest(client({ body: { ok: true }, status: 200 }, spy), {
      decision: 'approve',
      token: 'abc',
    })

    expect(result).toEqual({ decision: 'approve', ok: true })
    const [url, init] = spy.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/organisation/join-requests/respond')
    expect(JSON.parse(init.body as string)).toEqual({ decision: 'approve', token: 'abc' })
  })

  it('maps the refusals', async () => {
    expect(
      await respondToJoinRequest(client({ body: { error: { code: 'invalid_token' } }, status: 400 }), { decision: 'deny', token: 'x' }),
    ).toEqual({ error: 'invalid_token' })
    expect(
      await respondToJoinRequest(client({ body: { error: { code: 'request_unavailable' } }, status: 409 }), {
        decision: 'approve',
        token: 'x',
      }),
    ).toEqual({ error: 'request_unavailable' })
    expect(await respondToJoinRequest(client({ status: 503 }), { decision: 'deny', token: 'x' })).toEqual({
      error: 'unavailable',
    })
  })
})

describe('employer clients when the CMS cannot be reached @S-025', () => {
  const down: SignInClient = {
    cmsUrl: 'https://cms.example',
    fetch: (async () => {
      throw new Error('offline')
    }) as typeof fetch,
    siteKey: 'sk_test',
    tenantSlug: 'vwok',
  }

  it('answers unavailable instead of throwing', async () => {
    expect(await requestEmployerSignup(down, signup)).toEqual({ error: 'unavailable' })
    expect(await acceptOrganisationInvite(down, { token: 'abc' })).toEqual({ error: 'unavailable' })
    expect(await respondToJoinRequest(down, { decision: 'approve', token: 'abc' })).toEqual({ error: 'unavailable' })
  })
})
