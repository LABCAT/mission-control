import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import type { PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'

import { AccountAuthError, accountResponse, enforceRateLimit } from './account-auth'
import { createMemoryRateLimiter, type RateLimiter } from './rate-limit'

/**
 * One policy for every rate limit (S-136): per IP and per address, a 429 that says when to come
 * back, and a window that ends. The endpoint suites flood their own routes; this file is the
 * cross-cutting check that no endpoint was added without a limit, and that the shared limiter
 * keeps its promises.
 */

const here = import.meta.dirname
const siblings = (dir: string): string[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && !name.includes('.test.'))
    .map((name) => join(dir, name))

/**
 * Every file in these packages that registers a mutating endpoint. A file either limits it or is
 * listed here with the reason it need not be. A new endpoint file fails until someone decides.
 */
const NOT_LIMITED: Record<string, string> = {
  'admin-posting.ts': 'site-manager action in the admin, behind the admin login',
  'anonymise-user.ts': 'super-admin action in the admin',
  'approval.ts': 'site-manager action in the admin',
  'job-actions.ts': 'signed-in employer ending or cancelling their own job',
  'merge-organisations.ts': 'super-admin action in the admin',
  'retention.ts': 'super-admin action in the admin',
  'view-as.ts': 'super-admin start; the public redeem step is limited in account-auth.ts as view-as-redeem',
  'saved-jobs-endpoints.ts': 'signed-in seeker saving a job for themselves',
  'oauth-endpoints.ts': 'Xero admin connection, behind the admin login',
}

const endpointFiles = [
  ...siblings(here),
  ...siblings(join(here, '../../payload-jobs-alerts/src')),
  ...siblings(join(here, '../../payload-xero/src')),
].filter((file) => /method: '(?:post|put|patch|delete)'/.test(readFileSync(file, 'utf8')))

describe('every mutating endpoint is rate limited or says why not @S-136', () => {
  it('finds the endpoint files, so the scan cannot pass by finding nothing', () => {
    const names = endpointFiles.map((file) => file.split('/').pop())
    for (const known of ['apply.ts', 'forms.ts', 'views.ts', 'checkout.ts', 'view-as.ts', 'endpoints.ts']) {
      expect(names, known).toContain(known)
    }
  })

  it('limits each one that is open to visitors or signed-in users', () => {
    const unlimited = endpointFiles
      .filter((file) => !/enforceRateLimit|rateLimiter|RateLimiter/.test(readFileSync(file, 'utf8')))
      .map((file) => file.split('/').pop() ?? file)
      .filter((name) => !(name in NOT_LIMITED))

    expect(unlimited).toEqual([])
  })

  it('does not exempt a file that no longer registers an endpoint', () => {
    const names = endpointFiles.map((file) => file.split('/').pop())
    for (const exempt of Object.keys(NOT_LIMITED)) expect(names, exempt).toContain(exempt)
  })
})

const request = (ip: string): PayloadRequest =>
  ({ headers: new Headers({ 'x-end-user-ip': ip }) }) as unknown as PayloadRequest

const hit = async (limiter: RateLimiter, ip: string, identifier?: string) => {
  try {
    await enforceRateLimit({
      action: 'contact',
      identifier,
      options: { rateLimiter: limiter },
      req: request(ip),
      tenant: { id: 1 },
    })
    return null
  } catch (error) {
    return error as AccountAuthError
  }
}

const limiterOf = (limit = 2, clock = { now: 0 }) =>
  createMemoryRateLimiter({ limit, now: () => clock.now, windowMs: 60_000 })

describe('the shared limiter @S-136', () => {
  it('answers 429 with Retry-After once an IP is over its limit', async () => {
    const limiter = limiterOf()

    expect(await hit(limiter, '203.0.113.1')).toBeNull()
    expect(await hit(limiter, '203.0.113.1')).toBeNull()

    const blocked = await hit(limiter, '203.0.113.1')
    expect(blocked).toBeInstanceOf(AccountAuthError)
    expect(blocked?.status).toBe(429)
    expect(blocked?.headers).toEqual({ 'retry-after': '60' })

    // The wire answer carries the header, not only the error object.
    const response = accountResponse({ error: { code: blocked?.code } }, blocked!.status, blocked!.headers)
    expect(response.status).toBe(429)
    expect(response.headers.get('retry-after')).toBe('60')
  })

  it('limits one address across many IPs, so rotating IPs does not help', async () => {
    const limiter = limiterOf()

    expect(await hit(limiter, '198.51.100.1', 'a@example.com')).toBeNull()
    expect(await hit(limiter, '198.51.100.2', 'a@example.com')).toBeNull()
    expect((await hit(limiter, '198.51.100.3', 'a@example.com'))?.status).toBe(429)
  })

  it('leaves other visitors and other addresses alone', async () => {
    const limiter = limiterOf()
    for (let i = 0; i < 5; i += 1) await hit(limiter, '203.0.113.1', 'a@example.com')

    expect(await hit(limiter, '203.0.113.9', 'b@example.com')).toBeNull()
  })

  it('counts each action on its own, so a busy form does not lock out sign-in', async () => {
    const limiter = limiterOf(1)
    const other = (action: string) =>
      enforceRateLimit({ action, options: { rateLimiter: limiter }, req: request('203.0.113.1'), tenant: { id: 1 } })

    await other('contact')
    await expect(other('contact')).rejects.toMatchObject({ status: 429 })
    await expect(other('sign-in-request')).resolves.toBeUndefined()
  })

  it('does not share a limit between tenants', async () => {
    const limiter = limiterOf(1)
    const on = (id: number) =>
      enforceRateLimit({ action: 'contact', options: { rateLimiter: limiter }, req: request('203.0.113.1'), tenant: { id } })

    await on(1)
    await expect(on(1)).rejects.toMatchObject({ status: 429 })
    await expect(on(2)).resolves.toBeUndefined()
  })

  it('lets a visitor back in when the window has passed', async () => {
    const clock = { now: 0 }
    const limiter = limiterOf(1, clock)

    expect(await hit(limiter, '203.0.113.1')).toBeNull()
    expect((await hit(limiter, '203.0.113.1'))?.status).toBe(429)

    clock.now = 60_001
    expect(await hit(limiter, '203.0.113.1')).toBeNull()
  })
})
