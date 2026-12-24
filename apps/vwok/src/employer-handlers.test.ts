import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  handleAcceptInvite,
  handleEmployerSignup,
  handleJoinRequest,
  handleRegister,
  handleVerifyEmail,
  type EmployerEnv,
} from './employer-handlers'

const env: EmployerEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'

afterEach(() => vi.unstubAllGlobals())

const mockCMS = (response: { body?: unknown; status?: number }) => {
  const spy = vi.fn(async (..._args: unknown[]) => Response.json(response.body ?? {}, { status: response.status ?? 200 }))
  vi.stubGlobal('fetch', spy)

  return spy
}

const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = { origin: ORIGIN }) =>
  new Request(`${ORIGIN}${path}`, { body: new URLSearchParams(fields), headers, method: 'POST' })

const sentBody = (spy: ReturnType<typeof mockCMS>) => JSON.parse((spy.mock.calls[0]![1] as RequestInit).body as string)

describe('employer sign-up form @S-025', () => {
  const form = {
    'cf-turnstile-response': 'tok',
    email: 'Ada@Example.test',
    kind: 'agency',
    organisationName: 'Ada Recruits',
  }

  it('creates the account through the CMS and moves to the code page, keeping the address out of the URL', async () => {
    const spy = mockCMS({ status: 202 })
    const response = await handleEmployerSignup(post('/employer/sign-up/submit', { ...form, returnTo: '/account' }), env)

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account/sign-in/code?returnTo=%2Faccount')
    expect(response.headers.get('location')).not.toMatch(/ada/i)
    expect(response.headers.getSetCookie()).toEqual([
      'mc_sign_in_email=ada%40example.test; HttpOnly; Max-Age=900; Path=/account/sign-in; SameSite=Lax; Secure',
    ])
    expect(sentBody(spy)).toMatchObject({ email: 'ada@example.test', kind: 'agency', organisationName: 'Ada Recruits', turnstileToken: 'tok' })
  })

  it('answers a bot-trap hit exactly like a real sign-up, by forwarding it', async () => {
    const spy = mockCMS({ status: 202 })
    const response = await handleEmployerSignup(post('/x', { ...form, 'rp-website': 'spam' }), env)

    expect(sentBody(spy)['rp-website']).toBe('spam')
    expect(response.headers.get('location')).toBe('/account/sign-in/code')
  })

  it('goes back to the form without calling the CMS when the basics are missing', async () => {
    const spy = mockCMS({ status: 202 })

    for (const fields of [{ ...form, email: '' }, { ...form, organisationName: ' ' }, { ...form, kind: 'wizard' }]) {
      const response = await handleEmployerSignup(post('/x', fields), env)
      expect(response.headers.get('location')).toBe('/employer/sign-up?error=invalid_request')
    }
    expect(spy).not.toHaveBeenCalled()
  })

  it('shows the CMS refusal on the form and sets no cookie', async () => {
    mockCMS({ body: { error: { code: 'disposable_email' } }, status: 400 })
    const response = await handleEmployerSignup(post('/x', form), env)

    expect(response.headers.get('location')).toBe('/employer/sign-up?error=disposable_email')
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('refuses another site and a missing configuration without calling the CMS', async () => {
    const spy = mockCMS({ status: 202 })

    expect((await handleEmployerSignup(post('/x', form, { origin: 'https://evil.example' }), env)).status).toBe(403)
    expect((await handleEmployerSignup(post('/x', form), {})).status).toBe(503)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('accept invite form @S-060', () => {
  const form = { password: 'correct horse', passwordAgain: 'correct horse', token: 'tok123' }

  it('signs the invitee in with the session the CMS returned', async () => {
    const spy = mockCMS({ body: { expiresIn: 86_400, token: 'jwt' }, status: 200 })
    const response = await handleAcceptInvite(post('/account/accept-invite/submit', { ...form, firstName: 'Bo' }), env)

    expect(response.headers.get('location')).toBe('/account')
    expect(response.headers.getSetCookie()[0]).toBe('mc_session=jwt; HttpOnly; Max-Age=86400; Path=/; SameSite=Lax; Secure')
    expect(sentBody(spy)).toMatchObject({ firstName: 'Bo', password: 'correct horse', token: 'tok123' })
  })

  it('does not spend the invite on a password typo, and keeps the link so the person can fix it', async () => {
    const spy = mockCMS({ status: 200 })
    const response = await handleAcceptInvite(post('/x', { ...form, passwordAgain: 'different' }), env)

    expect(response.headers.get('location')).toBe('/account/accept-invite?error=password_mismatch&token=tok123')
    expect(spy).not.toHaveBeenCalled()
  })

  it('lets an existing member join without a password', async () => {
    const spy = mockCMS({ body: { expiresIn: 60, token: 'jwt' }, status: 200 })
    await handleAcceptInvite(post('/x', { password: '', passwordAgain: '', token: 'tok123' }), env)

    expect(sentBody(spy).password).toBeUndefined()
  })

  it('keeps the link only for errors the person can fix, and drops a dead one', async () => {
    mockCMS({ body: { error: { code: 'invalid_password' } }, status: 400 })
    expect((await handleAcceptInvite(post('/x', form), env)).headers.get('location')).toBe(
      '/account/accept-invite?error=invalid_password&token=tok123',
    )

    mockCMS({ body: { error: { code: 'invalid_token' } }, status: 400 })
    const dead = await handleAcceptInvite(post('/x', form), env)
    expect(dead.headers.get('location')).toBe('/account/accept-invite?error=invalid_token')
    expect(dead.headers.getSetCookie()).toEqual([])
  })

  it('refuses a request with no token', async () => {
    const spy = mockCMS({ status: 200 })
    const response = await handleAcceptInvite(post('/x', { password: 'a', passwordAgain: 'a' }), env)

    expect(response.headers.get('location')).toBe('/account/accept-invite?error=invalid_token')
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('join request form @S-063', () => {
  it('sends the owner’s decision and shows the result without the token', async () => {
    const spy = mockCMS({ body: { decision: 'approve', ok: true }, status: 200 })
    const response = await handleJoinRequest(post('/account/join-request/submit', { decision: 'approve', token: 'tok123' }), env)

    expect(sentBody(spy)).toEqual({ decision: 'approve', token: 'tok123' })
    expect(response.headers.get('location')).toBe('/account/join-request?done=approve')
  })

  it('ignores a decision that is neither, and a request with no token', async () => {
    const spy = mockCMS({ status: 200 })

    for (const fields of [{ decision: 'maybe', token: 't' }, { decision: 'deny', token: '' }]) {
      const response = await handleJoinRequest(post('/x', fields), env)
      expect(response.headers.get('location')).toBe('/account/join-request?error=invalid_token')
    }
    expect(spy).not.toHaveBeenCalled()
  })

  it('reports a spent or unknown link, and a merge that can no longer happen', async () => {
    mockCMS({ body: { error: { code: 'invalid_token' } }, status: 400 })
    expect((await handleJoinRequest(post('/x', { decision: 'deny', token: 't' }), env)).headers.get('location')).toBe(
      '/account/join-request?error=invalid_token',
    )

    mockCMS({ body: { error: { code: 'request_unavailable' } }, status: 409 })
    expect((await handleJoinRequest(post('/x', { decision: 'approve', token: 't' }), env)).headers.get('location')).toBe(
      '/account/join-request?error=request_unavailable',
    )
  })
})

describe('seeker sign-up and email verification (PJ-141) @S-074 @S-075', () => {
  const form = { email: 'Sam@Example.test', password: 'a-long-password', passwordAgain: 'a-long-password' }

  it('posts the registration to the CMS register endpoint and shows the same page whatever the answer', async () => {
    const spy = mockCMS({ status: 202 })
    const response = await handleRegister(post('/account/register/submit', form), env)

    expect(String(spy.mock.calls[0]![0])).toMatch(/\/api\/tenants\/[^/]+\/account\/register$/)
    expect(sentBody(spy)).toMatchObject({ email: 'sam@example.test', password: 'a-long-password' })
    expect(response.headers.get('location')).toBe('/account/register?done=1')
    expect(response.headers.get('location')).not.toMatch(/sam|password/i)
  })

  it('does not call the CMS when the two passwords differ or the email is missing', async () => {
    const spy = mockCMS({ status: 202 })

    expect((await handleRegister(post('/x', { ...form, passwordAgain: 'other-password' }), env)).headers.get('location')).toBe(
      '/account/register?error=password_mismatch',
    )
    expect((await handleRegister(post('/x', { ...form, email: '' }), env)).headers.get('location')).toBe(
      '/account/register?error=invalid_request',
    )
    expect(spy).not.toHaveBeenCalled()
  })

  it('shows a weak password and a throwaway address as such', async () => {
    mockCMS({ body: { error: { code: 'invalid_password' } }, status: 400 })
    expect((await handleRegister(post('/x', form), env)).headers.get('location')).toBe('/account/register?error=invalid_password')

    mockCMS({ body: { error: { code: 'disposable_email' } }, status: 400 })
    expect((await handleRegister(post('/x', form), env)).headers.get('location')).toBe('/account/register?error=disposable_email')
  })

  it('spends the emailed token on the verify-email endpoint and says when it is not valid', async () => {
    const spy = mockCMS({ status: 200 })
    const ok = await handleVerifyEmail(post('/account/verify-email/submit', { token: 'tok123' }), env)

    expect(String(spy.mock.calls[0]![0])).toMatch(/\/account\/verify-email$/)
    expect(sentBody(spy)).toEqual({ token: 'tok123' })
    expect(ok.headers.get('location')).toBe('/account/verify-email?done=1')

    mockCMS({ body: { error: { code: 'invalid_token' } }, status: 400 })
    expect((await handleVerifyEmail(post('/x', { token: 'bad' }), env)).headers.get('location')).toBe(
      '/account/verify-email?error=invalid_token',
    )
  })

  it('refuses a cross-site post', async () => {
    mockCMS({ status: 202 })
    expect((await handleRegister(post('/x', form, { origin: 'https://evil.example' }), env)).status).toBe(403)
  })
})
