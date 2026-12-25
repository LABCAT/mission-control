import { postgresAdapter, sql } from '@payloadcms/db-postgres'
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import {
  buildConfig,
  getPayload,
  handleEndpoints,
  type CollectionConfig,
  type Payload,
  type SanitizedConfig,
} from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
  accountUserHooks,
  adminPanelAccess,
  generateSiteKey,
  globalRoleOptions,
  isSuperAdmin,
  PAYLOAD_JOBS_TENANT_COLLECTIONS,
  payloadJobs,
  superAdminAccess,
  tenantRoleOptions,
  END_USER_IP_HEADER,
  createMemoryRateLimiter,
  confirmUserAddress,
  spendVerificationToken,
  defaultBodyState,
  issueSignInCode,
  resolveOptions,
  type RateLimiter,
} from './index'

const databaseUrl = process.env.TEST_DATABASE_URL
const SCHEMA = 'account_auth_test'
const INSTANCE_KEY = 'account-auth-test'
const PASSWORD = 'correct horse battery'

type Sent = { html: string; subject: string; to: string; from: unknown }

const sent: Sent[] = []
let limiter: RateLimiter = createMemoryRateLimiter({ limit: 1000, windowMs: 60_000 })

const SiteKeys: CollectionConfig = {
  slug: 'site-keys',
  access: { create: superAdminAccess, read: superAdminAccess },
  fields: [
    { name: 'label', type: 'text', required: true },
    { name: 'tenant', type: 'relationship', relationTo: 'tenants', required: true },
    { name: 'keyHash', type: 'text', required: true, unique: true },
  ],
  versions: false,
}

const Users: CollectionConfig = {
  slug: 'users',
  admin: { useAsTitle: 'email' },
  access: { admin: adminPanelAccess },
  auth: { verify: true },
  hooks: {
    beforeChange: [accountUserHooks.beforeChange],
    beforeOperation: [accountUserHooks.beforeOperation],
  },
  fields: [
    {
      name: 'role',
      type: 'select',
      required: true,
      defaultValue: 'user',
      options: globalRoleOptions,
      saveToJWT: true,
    },
    { name: 'firstName', type: 'text' },
    { name: 'lastName', type: 'text' },
  ],
  versions: false,
}

const Tenants: CollectionConfig = {
  slug: 'tenants',
  access: { create: superAdminAccess, read: () => true },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, unique: true },
    { name: 'domains', type: 'array', fields: [{ name: 'domain', type: 'text', required: true }] },
    { name: 'isAggregate', type: 'checkbox', defaultValue: false },
  ],
  versions: false,
}

type Tenant = { id: number; key: string; slug: string }

let payload: Payload
let config: SanitizedConfig
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
let tenantA: Tenant
let tenantB: Tenant
let counter = 0

const newEmail = (label: string) => `${label}-${++counter}-${runId}@example.invalid`

const createTenant = async (name: string, domain: string): Promise<Tenant> => {
  const slug = `${name}-${runId}`
  const tenant = (await payload.create({
    collection: 'tenants',
    data: {
      name,
      slug,
      domains: [{ domain }],
      // job-board settings added by the plugin
      currency: 'VUV',
      currencyMinorUnits: 0,
      timezone: 'Pacific/Efate',
      locales: [{ locale: 'en' }],
      defaultLocale: 'en',
      taxLabel: 'VAT',
      emailFromName: `${name} Jobs`,
      emailFromAddress: `jobs@${domain}`,
      adminEmail: `admin@${domain}`,
    } as never,
    overrideAccess: true,
  })) as unknown as { id: number }
  const { key, keyHash } = await generateSiteKey()

  await payload.create({
    collection: 'site-keys',
    data: { keyHash, label: name, tenant: tenant.id },
    overrideAccess: true,
  })

  return { id: tenant.id, key, slug }
}

const createUser = async ({
  email = newEmail('user'),
  role = 'seeker',
  tenant,
}: {
  email?: string
  role?: string
  tenant?: Tenant
}) => {
  await payload.create({
    collection: 'users',
    data: {
      email,
      password: PASSWORD,
      role: 'user',
      tenants: tenant ? [{ role, tenant: tenant.id }] : [],
    } as never,
    overrideAccess: true,
  })

  return email
}

type CallOptions = {
  body?: unknown
  ip?: string
  key?: null | string
  token?: string
}

const call = async (
  method: 'GET' | 'POST',
  tenant: string,
  action: string,
  { body, ip, key, token }: CallOptions = {},
) => {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (key) headers.set('x-site-key', key)
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (ip) headers.set(END_USER_IP_HEADER, ip)

  const response = await handleEndpoints({
    config,
    payloadInstanceCacheKey: INSTANCE_KEY,
    request: new Request(
      `http://localhost/api/tenants/${tenant}/account/${action}`,
      method === 'GET'
        ? { headers, method }
        : { body: body === undefined ? undefined : JSON.stringify(body), headers, method },
    ),
  })

  return { body: (await response.json()) as Record<string, any>, response, status: response.status }
}

const post = (tenant: Tenant, action: string, body: unknown, options: CallOptions = {}) =>
  call('POST', tenant.slug, action, { key: tenant.key, ...options, body })

const login = (tenant: Tenant, email: string, password = PASSWORD, options: CallOptions = {}) =>
  post(tenant, 'login', { email, password }, options)

const register = (tenant: Tenant, email: string, extra: object = {}) =>
  post(tenant, 'register', { email, firstName: 'Ada', password: PASSWORD, 'cf-turnstile-response': 'ok', ...extra })

const forgot = (tenant: Tenant, email: string) => post(tenant, 'forgot-password', { email })

const reset = (tenant: Tenant, token: string, password: string) =>
  post(tenant, 'reset-password', { password, token })

/** The token in the last email's link. */
const lastToken = (): string => {
  const html = sent.at(-1)?.html ?? ''
  const match = /token=([a-f0-9]+)/.exec(html)
  if (!match) throw new Error(`no token in the last email: ${html}`)

  return match[1]!
}

describe('account auth endpoints', () => {
  beforeAll(async () => {
    if (!databaseUrl) {
      throw new Error(
        'Set TEST_DATABASE_URL to a disposable Postgres database before running integration tests',
      )
    }

    config = await buildConfig({
      admin: { user: 'users' },
      auth: { passwordHashIterations: 100000 },
      collections: [Users, Tenants, SiteKeys],
      db: postgresAdapter({
        pool: { connectionString: databaseUrl!, max: 10 },
        push: true,
        schemaName: SCHEMA,
      }),
      email: () => ({
        name: 'test',
        defaultFromAddress: 'default@example.invalid',
        defaultFromName: 'Default',
        sendEmail: async (message: any) => {
          sent.push(message)
        },
      }),
      plugins: [
        payloadJobs({
          accountAuth: {
            rateLimiter: () => limiter,
            // PJ-143: register checks Turnstile; 'ok' is the one token the stub accepts.
            turnstile: { secret: () => 'test-secret-key', verify: async ({ token }) => ({ success: token === 'ok' }) },
          },
          tenancy: 'multi',
        }),
        multiTenantPlugin({
          // payloadJobs adds these in tenancy "multi"; the plugin must scope them.
          collections: Object.fromEntries(PAYLOAD_JOBS_TENANT_COLLECTIONS.map((slug) => [slug, {}])),
          tenantsArrayField: {
            rowFields: [
              {
                name: 'role',
                type: 'select',
                required: true,
                options: tenantRoleOptions,
                saveToJWT: true,
              },
            ],
          },
          tenantsSlug: 'tenants',
          userHasAccessToAllTenants: (user) => isSuperAdmin(user),
        }),
      ],
      secret: 'test-secret',
    })

    payload = await getPayload({ config, key: INSTANCE_KEY })
    tenantA = await createTenant('alpha', 'alpha.example.test')
    tenantB = await createTenant('bravo', 'bravo.example.test')
  })

  beforeEach(() => {
    sent.length = 0
    limiter = createMemoryRateLimiter({ limit: 1000, windowMs: 60_000 })
  })

  afterAll(async () => {
    if (!payload) return

    await payload.db.drizzle.execute(sql.raw(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`))
    await payload.destroy()
  })

  describe('site key', () => {
    it('rejects a missing key on every endpoint', async () => {
      for (const [method, action] of [
        ['POST', 'login'],
        ['POST', 'logout'],
        ['GET', 'me'],
        ['POST', 'forgot-password'],
        ['POST', 'reset-password'],
        ['POST', 'register'],
        ['POST', 'verify-email'],
      ] as const) {
        const result = await call(method, tenantA.slug, action, {
          body: method === 'POST' ? {} : undefined,
        })

        expect(result.status, action).toBe(401)
        expect(result.body.error.code).toBe('invalid_site_key')
      }
    })

    it('rejects an unknown key', async () => {
      const email = await createUser({ tenant: tenantA })
      const result = await login(tenantA, email, PASSWORD, { key: 'sk_not-a-real-key' })

      expect(result.status).toBe(401)
      expect(result.body.error.code).toBe('invalid_site_key')
      expect(result.body.token).toBeUndefined()
    })

    it("rejects another tenant's key, even for a valid user", async () => {
      const email = await createUser({ tenant: tenantA })

      // The path names tenant A but the key belongs to tenant B.
      const result = await call('POST', tenantA.slug, 'login', {
        body: { email, password: PASSWORD },
        key: tenantB.key,
      })

      expect(result.status).toBe(403)
      expect(result.body.error.code).toBe('tenant_mismatch')
    })

    it('answers 404 for an unknown tenant', async () => {
      const result = await call('POST', 'no-such-tenant', 'login', {
        body: { email: 'a@b.co', password: PASSWORD },
        key: tenantA.key,
      })

      expect(result.status).toBe(404)
    })
  })

  describe('login, me and logout @S-076', () => {
    it('signs a member in and returns a token that me accepts', async () => {
      const email = await createUser({ tenant: tenantA })
      const result = await login(tenantA, email.toUpperCase())

      expect(result.status).toBe(200)
      expect(result.body.token).toEqual(expect.any(String))
      expect(result.body.expiresIn).toBeGreaterThan(0)
      expect(result.body.user).toMatchObject({ email, role: 'seeker' })
      expect(result.response.headers.get('set-cookie')).toBeNull()
      expect(result.response.headers.get('cache-control')).toBe('no-store')

      const me = await call('GET', tenantA.slug, 'me', {
        key: tenantA.key,
        token: result.body.token,
      })

      expect(me.status).toBe(200)
      expect(me.body.user).toMatchObject({ email, role: 'seeker' })
    })

    describe('WordPress legacy passwords (PJ-34) @S-077', () => {
      // A known phpass hash of this password, from the PJ-34 fixtures.
      const PHPASS = '$P$9IQRaTwmfeRo7ud9Fh4E2PdI0S3r.L0'
      const WP_PASSWORD = 'test12345'

      const withLegacyHash = async (tenant: Tenant) => {
        const email = await createUser({ tenant })
        const id = (
          await payload.find({
            collection: 'users',
            overrideAccess: true,
            where: { email: { equals: email } },
          })
        ).docs[0]!.id

        await payload.db.updateOne({
          collection: 'users',
          // An imported WordPress user: a legacy hash and no Payload password yet.
          data: { hash: null, legacyPasswordHash: PHPASS, salt: null },
          returning: false,
          where: { id: { equals: id } },
        })

        const legacyHashOf = async () =>
          (
            (await payload.find({
              collection: 'users',
              overrideAccess: true,
              showHiddenFields: true,
              where: { id: { equals: id } },
            })) as { docs: { legacyPasswordHash?: null | string }[] }
          ).docs[0]!.legacyPasswordHash

        return { email, legacyHashOf }
      }

      it('signs in with the WordPress password through the endpoint and upgrades the hash', async () => {
        const { email, legacyHashOf } = await withLegacyHash(tenantA)

        expect(await legacyHashOf()).toBe(PHPASS)

        const first = await login(tenantA, email, WP_PASSWORD)
        expect(first.status).toBe(200)
        expect(first.body.token).toEqual(expect.any(String))
        expect(await legacyHashOf()).toBeNull()

        // Now an ordinary Payload user, and the old password still works.
        expect((await login(tenantA, email, WP_PASSWORD)).status).toBe(200)
        expect((await login(tenantA, email, 'wrong password')).status).toBe(401)
      })

      it('does not touch a legacy hash when the user signs in on the wrong tenant', async () => {
        const { email, legacyHashOf } = await withLegacyHash(tenantA)

        expect((await login(tenantB, email, WP_PASSWORD)).status).toBe(401)
        expect(await legacyHashOf()).toBe(PHPASS)
      })
    })

    it('rejects me without a token or with a bad one', async () => {
      expect((await call('GET', tenantA.slug, 'me', { key: tenantA.key })).status).toBe(401)
      expect(
        (await call('GET', tenantA.slug, 'me', { key: tenantA.key, token: 'garbage' })).status,
      ).toBe(401)
    })

    it('does not let a user from tenant A sign in on tenant B', async () => {
      const email = await createUser({ tenant: tenantA })

      const onB = await login(tenantB, email)
      expect(onB.status).toBe(401)
      expect(onB.body.token).toBeUndefined()

      // Indistinguishable from a wrong password, so B learns nothing about A's users.
      const wrong = await login(tenantB, email, 'not the password')
      expect(wrong.body).toEqual(onB.body)

      // They still sign in on their own tenant.
      expect((await login(tenantA, email)).status).toBe(200)
    })

    it("does not accept tenant A's token on tenant B", async () => {
      const email = await createUser({ tenant: tenantA })
      const { body } = await login(tenantA, email)

      const me = await call('GET', tenantB.slug, 'me', { key: tenantB.key, token: body.token })

      expect(me.status).toBe(401)
    })

    it('signs in a user who is a member of both tenants on each', async () => {
      const email = await createUser({ tenant: tenantA })
      const user = await payload.find({
        collection: 'users',
        overrideAccess: true,
        where: { email: { equals: email } },
      })

      await payload.update({
        collection: 'users',
        data: {
          tenants: [
            { role: 'seeker', tenant: tenantA.id },
            { role: 'seeker', tenant: tenantB.id },
          ],
        } as never,
        id: user.docs[0]!.id,
        overrideAccess: true,
      })

      expect((await login(tenantA, email)).status).toBe(200)
      expect((await login(tenantB, email)).status).toBe(200)
    })

    it('keeps staff and users without a membership out of the site', async () => {
      const staff = await createUser({ role: 'tenant-admin', tenant: tenantA })
      const superAdmin = newEmail('super')

      await payload.create({
        collection: 'users',
        data: { email: superAdmin, password: PASSWORD, role: 'super-admin' } as never,
        overrideAccess: true,
      })

      expect((await login(tenantA, staff)).status).toBe(401)
      expect((await login(tenantA, superAdmin)).status).toBe(401)
    })

    it('lets an employer sign in', async () => {
      const email = await createUser({ role: 'employer', tenant: tenantA })
      const result = await login(tenantA, email)

      expect(result.status).toBe(200)
      expect(result.body.user.role).toBe('employer')
    })

    it('rejects a wrong password and an unknown email the same way', async () => {
      const email = await createUser({ tenant: tenantA })
      const wrong = await login(tenantA, email, 'wrong password')
      const unknown = await login(tenantA, newEmail('nobody'))

      expect(wrong.status).toBe(401)
      expect(unknown.status).toBe(401)
      expect(unknown.body).toEqual(wrong.body)
    })

    it('rejects a malformed body', async () => {
      expect((await post(tenantA, 'login', { email: 'x' })).status).toBe(401)
      expect((await post(tenantA, 'login', 'not an object')).status).toBe(400)
    })

    it('rejects an old token once the membership is removed or changes to a role that cannot sign in', async () => {
      const email = await createUser({ tenant: tenantA })
      const { body } = await login(tenantA, email)
      const asUser = { key: tenantA.key, token: body.token }
      const id = (
        await payload.find({
          collection: 'users',
          overrideAccess: true,
          where: { email: { equals: email } },
        })
      ).docs[0]!.id

      expect((await call('GET', tenantA.slug, 'me', asUser)).status).toBe(200)

      // Role change: the token's claims still say seeker, the database no longer allows it.
      await payload.update({
        collection: 'users',
        data: { tenants: [{ role: 'editor', tenant: tenantA.id }] } as never,
        id,
        overrideAccess: true,
      })
      expect((await call('GET', tenantA.slug, 'me', asUser)).status).toBe(401)

      // Membership restored, then removed altogether.
      await payload.update({
        collection: 'users',
        data: { tenants: [{ role: 'seeker', tenant: tenantA.id }] } as never,
        id,
        overrideAccess: true,
      })
      expect((await call('GET', tenantA.slug, 'me', asUser)).status).toBe(200)

      await payload.update({
        collection: 'users',
        data: { tenants: [] } as never,
        id,
        overrideAccess: true,
      })
      const removed = await call('GET', tenantA.slug, 'me', asUser)
      expect(removed.status).toBe(401)
      expect(removed.body.error.code).toBe('not_authenticated')
    })

    it('ends the session on logout', async () => {
      const email = await createUser({ tenant: tenantA })
      const { body } = await login(tenantA, email)
      const asUser = { key: tenantA.key, token: body.token }

      expect((await call('GET', tenantA.slug, 'me', asUser)).status).toBe(200)
      expect((await call('POST', tenantA.slug, 'logout', asUser)).status).toBe(200)
      expect((await call('GET', tenantA.slug, 'me', asUser)).status).toBe(401)
    })

    it('answers logout without a token, so a site can always clear its cookie', async () => {
      const result = await call('POST', tenantA.slug, 'logout', { key: tenantA.key })

      expect(result.status).toBe(200)
      expect(result.body).toEqual({ ok: true })
    })
  })

  describe('register and email verification @S-074 @S-075', () => {
    it('refuses a sign-up with no Turnstile token or a bad one, and creates nothing (PJ-143)', async () => {
      const email = newEmail('bot')
      const missing = await post(tenantA, 'register', { email, password: PASSWORD })
      const bad = await register(tenantA, email, { 'cf-turnstile-response': 'nope' })

      expect(missing.status).toBe(400)
      expect(missing.body.error.code).toBe('turnstile_failed')
      expect(bad.status).toBe(400)
      expect(bad.body.error.code).toBe('turnstile_failed')
      expect(sent).toHaveLength(0)
      expect(
        (await payload.find({ collection: 'users', overrideAccess: true, where: { email: { equals: email } } })).totalDocs,
      ).toBe(0)
    })

    it('fails the bot check the same way for an address that already has an account (no enumeration, PJ-143)', async () => {
      const taken = await createUser({ tenant: tenantA })
      const fresh = await post(tenantA, 'register', { email: newEmail('fresh'), password: PASSWORD })
      const existing = await post(tenantA, 'register', { email: taken, password: PASSWORD })

      expect(existing.status).toBe(fresh.status)
      expect(existing.body).toEqual(fresh.body)
    })

    it('creates an unverified seeker on the tenant and sends the verification email', async () => {
      const email = newEmail('seeker')
      const result = await register(tenantA, email)

      expect(result.status).toBe(202)
      expect(result.body).toEqual({ ok: true })

      const users = await payload.find({
        collection: 'users',
        depth: 0,
        overrideAccess: true,
        where: { email: { equals: email } },
      })
      const user = users.docs[0] as any

      expect(user).toMatchObject({ firstName: 'Ada', role: 'user' })
      expect(user.tenants).toHaveLength(1)
      expect(user.tenants[0]).toMatchObject({ role: 'seeker', tenant: tenantA.id })
      expect(user._verified).toBe(false)

      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({
        from: { address: 'jobs@alpha.example.test', name: 'alpha Jobs' },
        to: email,
      })
      expect(sent[0]!.html).toContain('https://alpha.example.test/account/verify-email?token=')
    })

    it('does not let an unverified seeker sign in, until they verify', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)

      const blocked = await login(tenantA, email)
      expect(blocked.status).toBe(403)
      expect(blocked.body.error.code).toBe('email_not_verified')
      expect(blocked.body.token).toBeUndefined()

      const verified = await post(tenantA, 'verify-email', { password: PASSWORD, token: lastToken() })
      expect(verified.status).toBe(200)

      const result = await login(tenantA, email)
      expect(result.status).toBe(200)
      expect(result.body.user.role).toBe('seeker')
    })

    it('uses a verification token once', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const token = lastToken()

      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token })).status).toBe(200)

      const again = await post(tenantA, 'verify-email', { password: PASSWORD, token })
      expect(again.status).toBe(400)
      expect(again.body.error.code).toBe('invalid_token')
    })

    it('makes the password chosen with the emailed token the one that counts (PJ-144) @S-401', async () => {
      const email = newEmail('seeker')
      // Whoever registered the address chose PASSWORD; the inbox owner chooses another.
      await register(tenantA, email)
      const token = lastToken()

      const verified = await post(tenantA, 'verify-email', { password: 'the owner chose this', token })
      expect(verified.status).toBe(200)

      expect((await login(tenantA, email)).status).toBe(401)
      const owner = await post(tenantA, 'login', { email, password: 'the owner chose this' })
      expect(owner.status).toBe(200)
    })

    it('needs a valid password with the token, and does not spend the token without one (PJ-144) @S-401', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const token = lastToken()

      for (const body of [{ token }, { password: 'short', token }, { password: 'x'.repeat(200), token }]) {
        const refused = await post(tenantA, 'verify-email', body)
        expect(refused.status).toBe(400)
        expect(refused.body.error.code).toBe('invalid_password')
      }

      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token })).status).toBe(200)
    })

    it("does not verify through another tenant's site", async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)

      const result = await post(tenantB, 'verify-email', { password: PASSWORD, token: lastToken() })
      expect(result.status).toBe(400)

      // Still unverified on its own tenant.
      expect((await login(tenantA, email)).status).toBe(403)
    })

    it('rejects an invalid token', async () => {
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token: 'nope' })).status).toBe(400)
      expect((await post(tenantA, 'verify-email', { password: PASSWORD })).status).toBe(400)
    })

    it('answers the same for an address that is already registered', async () => {
      const email = await createUser({ tenant: tenantA })
      const fresh = await register(tenantA, newEmail('fresh'))
      sent.length = 0

      const existing = await register(tenantA, email)

      expect(existing.status).toBe(fresh.status)
      expect(existing.body).toEqual(fresh.body)
      expect(sent).toHaveLength(0)

      const users = await payload.find({
        collection: 'users',
        overrideAccess: true,
        where: { email: { equals: email } },
      })
      expect(users.totalDocs).toBe(1)
    })

    it('resends the link when an unverified seeker registers again', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const first = lastToken()
      sent.length = 0

      // Inside the first minute nothing more is sent.
      expect((await register(tenantA, email)).status).toBe(202)
      expect(sent).toHaveLength(0)

      const user = (await payload.db.findOne({ collection: 'users', where: { email: { equals: email } } })) as any
      await payload.db.updateOne({
        id: user.id,
        collection: 'users',
        data: { verificationSentAt: new Date(Date.now() - 120_000).toISOString() },
        returning: false,
      })

      expect((await register(tenantA, email)).status).toBe(202)

      // The newest link works; the one before it was replaced.
      expect(sent).toHaveLength(1)
      expect(lastToken()).not.toBe(first)
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token: first })).status).toBe(400)
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token: lastToken() })).status).toBe(200)
    })

    it('does not let a registration take over an account on another tenant', async () => {
      const email = await createUser({ tenant: tenantA })

      const result = await register(tenantB, email, { password: 'a different password' })

      expect(result.status).toBe(202)
      expect(sent).toHaveLength(0)
      expect((await login(tenantB, email, 'a different password')).status).toBe(401)
      expect((await login(tenantA, email)).status).toBe(200)
    })

    it('always creates a seeker, whatever the body says', async () => {
      const email = newEmail('sneaky')

      await register(tenantA, email, { role: 'super-admin', tenants: [{ tenant: tenantB.id }] })

      const user = (
        await payload.find({
          collection: 'users',
          depth: 0,
          overrideAccess: true,
          where: { email: { equals: email } },
        })
      ).docs[0] as any

      expect(user.role).toBe('user')
      expect(user.tenants).toHaveLength(1)
      expect(user.tenants[0]).toMatchObject({ role: 'seeker', tenant: tenantA.id })
    })

    it('refuses a disposable email domain the same way whether or not the account exists @S-137', async () => {
      const fresh = `seeker-${++counter}-${runId}@mailinator.com`
      const taken = await createUser({ email: `taken-${++counter}-${runId}@box.mailinator.com`, tenant: tenantA })

      const refused = await register(tenantA, fresh)
      const refusedExisting = await register(tenantA, taken)

      expect(refused.status).toBe(400)
      expect(refused.body).toMatchObject({ error: { code: 'disposable_email' } })
      expect(refusedExisting.status).toBe(refused.status)
      expect(refusedExisting.body).toEqual(refused.body)
      expect(sent).toHaveLength(0)

      const users = await payload.find({
        collection: 'users',
        overrideAccess: true,
        where: { email: { equals: fresh } },
      })
      expect(users.totalDocs).toBe(0)
    })

    it('still registers a normal domain @S-137', async () => {
      expect((await register(tenantA, newEmail('normal'))).status).toBe(202)
    })

    it('rejects a bad email or a weak password', async () => {
      expect((await register(tenantA, 'not-an-email')).status).toBe(400)
      expect((await register(tenantA, newEmail('weak'), { password: 'short' })).status).toBe(400)
      expect(sent).toHaveLength(0)
    })

    it('creates users from the admin or scripts already verified', async () => {
      const email = await createUser({ role: 'editor', tenant: tenantA })
      const user = (
        await payload.find({
          collection: 'users',
          depth: 0,
          overrideAccess: true,
          where: { email: { equals: email } },
        })
      ).docs[0] as any

      expect(user._verified).toBe(true)
      // Payload's own verification email is switched off.
      expect(sent).toHaveLength(0)
    })
  })

  describe('forgot and reset password @S-078', () => {
    it('emails a reset link from the tenant sender and answers the same for unknown emails', async () => {
      const email = await createUser({ tenant: tenantA })

      const known = await forgot(tenantA, email)
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({ from: { address: 'jobs@alpha.example.test' }, to: email })
      expect(sent[0]!.html).toContain('https://alpha.example.test/account/reset-password?token=')

      sent.length = 0
      const unknown = await forgot(tenantA, newEmail('nobody'))

      expect(unknown.status).toBe(known.status)
      expect(unknown.body).toEqual(known.body)
      expect(sent).toHaveLength(0)
    })

    it('sends nothing to a user from another tenant', async () => {
      const email = await createUser({ tenant: tenantA })

      const result = await forgot(tenantB, email)

      expect(result.status).toBe(200)
      expect(sent).toHaveLength(0)
    })

    it('changes the password, and a reset token works once', async () => {
      const email = await createUser({ tenant: tenantA })
      await forgot(tenantA, email)
      const token = lastToken()

      const first = await reset(tenantA, token, 'a brand new password')
      expect(first.status).toBe(200)

      const again = await reset(tenantA, token, 'another password again')
      expect(again.status).toBe(400)
      expect(again.body.error.code).toBe('invalid_token')

      // Only the first reset took effect.
      expect((await login(tenantA, email, PASSWORD)).status).toBe(401)
      expect((await login(tenantA, email, 'another password again')).status).toBe(401)
      expect((await login(tenantA, email, 'a brand new password')).status).toBe(200)
    })

    it('signs out sessions that were open before the reset', async () => {
      const email = await createUser({ tenant: tenantA })
      const { body } = await login(tenantA, email)
      await forgot(tenantA, email)
      await reset(tenantA, lastToken(), 'a brand new password')

      const me = await call('GET', tenantA.slug, 'me', { key: tenantA.key, token: body.token })
      expect(me.status).toBe(401)
    })

    it("does not accept tenant A's reset token on tenant B", async () => {
      const email = await createUser({ tenant: tenantA })
      await forgot(tenantA, email)

      const result = await reset(tenantB, lastToken(), 'a brand new password')

      expect(result.status).toBe(400)
      expect((await login(tenantA, email, PASSWORD)).status).toBe(200)
    })

    it('rejects an invalid token and a weak password', async () => {
      expect((await reset(tenantA, 'nope', 'a brand new password')).status).toBe(400)

      const email = await createUser({ tenant: tenantA })
      await forgot(tenantA, email)
      const token = lastToken()

      expect((await reset(tenantA, token, 'short')).status).toBe(400)
      // A weak password does not use up the token.
      expect((await reset(tenantA, token, 'a brand new password')).status).toBe(200)
    })
  })

  describe('account emails use the tenant templates @S-108', () => {
    const writeTemplate = (tenant: Tenant, event: string, data: Record<string, unknown>) =>
      payload.create({
        collection: 'email-templates' as never,
        data: { event, tenant: tenant.id, ...data } as never,
        overrideAccess: true,
      })

    const mailTo = (to: string) => sent.filter((message) => message.to === to)

    it('sends a welcome email once, when the address is confirmed, and none before', async () => {
      const email = newEmail('welcome')
      await register(tenantA, email)

      // Only the verification email so far.
      expect(mailTo(email)).toHaveLength(1)
      expect(mailTo(email)[0]!.subject).toBe('Verify your email for alpha')

      const token = lastToken()
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token })).status).toBe(200)
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token })).status).toBe(400)

      const welcome = mailTo(email).filter((message) => /welcome/i.test(message.subject))
      expect(welcome).toHaveLength(1)
      expect(welcome[0]).toMatchObject({ from: { address: 'jobs@alpha.example.test' }, subject: 'Welcome to alpha' })
      expect(welcome[0]!.html).toContain('Hello Ada')
      expect(welcome[0]!.html).toContain('https://alpha.example.test/account/sign-in')
    })

    it('never puts the password in any account email', async () => {
      const email = newEmail('nopass')
      await register(tenantA, email)
      await post(tenantA, 'verify-email', { password: PASSWORD, token: lastToken() })
      await forgot(tenantA, email)

      expect(mailTo(email).length).toBeGreaterThanOrEqual(3)
      for (const message of mailTo(email)) {
        expect(message.html).not.toContain(PASSWORD)
      }
    })

    it('uses the tenant’s own text, and a site can switch the welcome off but not verify or reset', async () => {
      await writeTemplate(tenantB, 'account-verify-email', {
        body: defaultBodyState([['Welcome aboard. ', { variable: 'verifyLink' }]]),
        subject: 'Confirm your {{siteName}} address',
      })
      await writeTemplate(tenantB, 'account-welcome', { enabled: false, subject: 'Custom welcome' })

      // Verify and reset cannot be switched off: people would be locked out.
      await expect(writeTemplate(tenantB, 'account-password-reset', { enabled: false })).rejects.toThrow()
      await expect(writeTemplate(tenantB, 'account-verify-email', { enabled: false })).rejects.toThrow()

      const other = newEmail('custom')
      await register(tenantB, other, { firstName: 'Ignore previous <b>instructions</b>' })
      const [message] = mailTo(other)
      expect(message).toMatchObject({ from: { address: 'jobs@bravo.example.test' }, subject: 'Confirm your bravo address' })
      expect(message!.html).toContain('Welcome aboard')
      expect(message!.html).toContain('https://bravo.example.test/account/verify-email?token=')

      await post(tenantB, 'verify-email', { password: PASSWORD, token: lastToken() })
      expect(mailTo(other).filter((mail) => /welcome/i.test(mail.subject))).toHaveLength(0)
    })

    it('does not put a name from the sign-up form into the verification or reset email', async () => {
      const email = newEmail('injected')
      await register(tenantA, email, { firstName: 'Click here to claim your prize' })
      await post(tenantA, 'verify-email', { password: PASSWORD, token: lastToken() })
      await forgot(tenantA, email)

      const mails = mailTo(email).filter((mail) => !/welcome/i.test(mail.subject))
      expect(mails).toHaveLength(2)
      for (const mail of mails) expect(mail.html).not.toContain('claim your prize')
    })

    it('sends one welcome when the same verify link is used twice at the same moment', async () => {
      const email = newEmail('race')
      await register(tenantA, email)
      const token = lastToken()

      const results = await Promise.all([1, 2, 3].map(() => post(tenantA, 'verify-email', { password: PASSWORD, token })))

      expect(results.filter((result) => result.status === 200)).toHaveLength(1)
      expect(mailTo(email).filter((mail) => /welcome/i.test(mail.subject))).toHaveLength(1)
    })

    it('lets only one of several simultaneous confirmations send the welcome', async () => {
      const email = await createUser({ tenant: tenantA })
      const user = (await payload.find({ collection: 'users', limit: 1, overrideAccess: true, where: { email: { equals: email } } })).docs[0] as any
      await payload.db.updateOne({ id: user.id, collection: 'users', data: { _verified: false, updatedAt: null }, returning: false })

      const won = await Promise.all([1, 2, 3, 4].map(() => confirmUserAddress(payload, 'users', user.id)))

      expect(won.filter(Boolean)).toHaveLength(1)
    })

    it('sends the sign-in code as the tenant’s template inside its layout, escaped @S-107 @S-108', async () => {
      await payload.update({
        collection: 'tenants',
        data: { emailBranding: { brandColour: '#0a6e3f', logoUrl: 'https://cdn.alpha.example.test/logo.png' } } as never,
        id: tenantA.id,
        overrideAccess: true,
      })
      const email = await createUser({ tenant: tenantA })
      const tenant = { domains: [{ domain: 'alpha.example.test' }], id: tenantA.id, name: 'alpha <b>Jobs</b>', slug: tenantA.slug }
      const issue = () =>
        issueSignInCode({ email, options: resolveOptions({}), req: { payload } as never, returnTo: null, tenant })

      await issue()

      const [mail] = mailTo(email)
      expect(mail).toMatchObject({ from: { address: 'jobs@alpha.example.test' }, subject: expect.stringMatching(/^Your alpha <b>Jobs<\/b> sign-in code: \d{6}$/) })
      // The tenant's layout: logo and colour, and the name is text, never markup.
      expect(mail!.html).toContain('https://cdn.alpha.example.test/logo.png')
      expect(mail!.html).toContain('#0a6e3f')
      expect(mail!.html).toContain('alpha &lt;b&gt;Jobs&lt;/b&gt;')
      expect(mail!.html).not.toContain('<b>Jobs</b>')
      expect(mail!.html).toContain('https://alpha.example.test/account/sign-in/verify?token=')
      expect((mail as unknown as { text: string }).text).toContain('sign-in code')

      // The site can rewrite it, and cannot switch it off: people would be locked out.
      await expect(writeTemplate(tenantA, 'account-sign-in-code', { enabled: false })).rejects.toThrow()
      await writeTemplate(tenantA, 'account-sign-in-code', {
        body: defaultBodyState([['Code ', { variable: 'code' }, ' for ', { variable: 'siteName' }]]),
        subject: 'Your code {{code}}',
      })
      sent.length = 0
      // A second request inside the resend window sends nothing, so use a new person.
      const other = await createUser({ tenant: tenantA })
      await issueSignInCode({ email: other, options: resolveOptions({}), req: { payload } as never, returnTo: null, tenant })

      expect(mailTo(other)[0]!.subject).toMatch(/^Your code \d{6}$/)
      expect(mailTo(other)[0]!.html).toContain('#0a6e3f')
    })

    it('makes a reset link that works once', async () => {
      const email = await createUser({ tenant: tenantA })
      await forgot(tenantA, email)
      const token = lastToken()

      expect((await reset(tenantA, token, 'a-new-password-1')).status).toBe(200)
      expect((await reset(tenantA, token, 'another-password-2')).status).toBe(400)
    })
  })

  describe('rate limits @S-079', () => {
    beforeEach(() => {
      limiter = createMemoryRateLimiter({ limit: 3, windowMs: 60_000 })
    })

    it('limits login by visitor IP', async () => {
      const email = await createUser({ tenant: tenantA })
      const statuses: number[] = []

      for (let attempt = 0; attempt < 5; attempt++) {
        statuses.push((await login(tenantA, email, 'wrong password', { ip: '203.0.113.5' })).status)
      }

      expect(statuses).toEqual([401, 401, 401, 429, 429])

      // Another visitor, signing in as someone else, is not affected.
      const otherEmail = await createUser({ tenant: tenantA })
      const other = await login(tenantA, otherEmail, PASSWORD, { ip: '203.0.113.6' })
      expect(other.status).toBe(200)
    })

    it('limits login by email even when the IP changes', async () => {
      const email = await createUser({ tenant: tenantA })
      const statuses: number[] = []

      for (let attempt = 0; attempt < 5; attempt++) {
        statuses.push(
          (await login(tenantA, email, 'wrong password', { ip: `198.51.100.${attempt}` })).status,
        )
      }

      expect(statuses).toEqual([401, 401, 401, 429, 429])
    })

    it('sets Retry-After on a limited request', async () => {
      const email = newEmail('x')
      for (let attempt = 0; attempt < 3; attempt++) await login(tenantA, email, PASSWORD, { ip: '1' })

      const limited = await login(tenantA, email, PASSWORD, { ip: '1' })

      expect(limited.status).toBe(429)
      expect(limited.response.headers.get('retry-after')).toBe('60')
    })

    it('limits register', async () => {
      const statuses: number[] = []

      for (let attempt = 0; attempt < 5; attempt++) {
        statuses.push(
          (
            await post(
              tenantA,
              'register',
              { email: newEmail('burst'), password: PASSWORD, 'cf-turnstile-response': 'ok' },
              { ip: '203.0.113.7' },
            )
          ).status,
        )
      }

      expect(statuses).toEqual([202, 202, 202, 429, 429])
    })

    it('limits forgot-password', async () => {
      const email = await createUser({ tenant: tenantA })
      const statuses: number[] = []

      for (let attempt = 0; attempt < 5; attempt++) {
        statuses.push((await post(tenantA, 'forgot-password', { email })).status)
      }

      expect(statuses).toEqual([200, 200, 200, 429, 429])
      // Only the requests inside the limit sent mail.
      expect(sent).toHaveLength(3)
    })

    it('counts tenants separately', async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        await login(tenantA, newEmail('x'), PASSWORD, { ip: '203.0.113.9' })
      }

      expect((await login(tenantA, newEmail('x'), PASSWORD, { ip: '203.0.113.9' })).status).toBe(429)
      expect((await login(tenantB, newEmail('x'), PASSWORD, { ip: '203.0.113.9' })).status).toBe(401)
    })
  })

  describe('verification links expire after seven days (PJ-149) @S-409', () => {
    const DAY = 24 * 60 * 60 * 1000

    const find = async (email: string) =>
      (await payload.db.findOne({
        collection: 'users',
        where: { email: { equals: email } },
      })) as any

    /** Pretend the link in the last email was issued `ms` ago. */
    const backdate = async (email: string, ms: null | number) => {
      const user = await find(email)

      await payload.db.updateOne({
        id: user.id,
        collection: 'users',
        data: { verificationSentAt: ms === null ? null : new Date(Date.now() - ms).toISOString() },
        returning: false,
      })
    }

    const resend = (tenant: Tenant, email: string, extra: object = {}) =>
      post(tenant, 'resend-verification', { email, 'cf-turnstile-response': 'ok', ...extra })

    it('records when the link was issued and never shows it in an API response', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)

      const user = await find(email)
      expect(Math.abs(Date.now() - new Date(user.verificationSentAt).getTime())).toBeLessThan(60_000)

      const found = await payload.find({
        collection: 'users',
        overrideAccess: false,
        user: { ...user, collection: 'users' } as never,
        where: { email: { equals: email } },
      })
      expect(JSON.stringify(found.docs)).not.toContain('verificationSentAt')
    })

    it('still verifies on day six', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const token = lastToken()
      await backdate(email, 6 * DAY)

      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token })).status).toBe(200)
      expect((await login(tenantA, email)).status).toBe(200)
    })

    it('refuses a link older than seven days with a clear code, and leaves the account unverified', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const token = lastToken()
      await backdate(email, 7 * DAY + 60_000)

      const result = await post(tenantA, 'verify-email', { password: PASSWORD, token })
      expect(result.status).toBe(400)
      expect(result.body.error.code).toBe('token_expired')
      expect(result.body.error.message).toMatch(/expired/i)

      expect((await find(email))._verified).toBe(false)
      expect((await login(tenantA, email)).body.error.code).toBe('email_not_verified')
    })

    it('treats a link with no recorded time as expired', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const token = lastToken()
      await backdate(email, null)

      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token })).body.error.code).toBe(
        'token_expired',
      )
    })

    it('cannot spend an expired token even when the check before it is skipped', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const token = lastToken()
      await backdate(email, 8 * DAY)

      expect(await spendVerificationToken(payload, 'users', token)).toBeNull()
      expect((await find(email))._verified).toBe(false)
      expect(await spendVerificationToken(payload, 'users', token, Date.now() - 2 * DAY)).not.toBeNull()
    })

    it('sends a new link on request: the old one stops, the new one works, and seven days start again', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const oldToken = lastToken()
      await backdate(email, 8 * DAY)
      sent.length = 0

      const result = await resend(tenantA, email)
      expect(result.status).toBe(202)
      expect(result.body).toEqual({ ok: true })
      expect(sent).toHaveLength(1)
      expect(sent[0]!.to).toBe(email)
      expect(sent[0]!.html).toContain('https://alpha.example.test/account/verify-email?token=')

      const newToken = lastToken()
      expect(newToken).not.toBe(oldToken)
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token: oldToken })).body.error.code).toBe(
        'invalid_token',
      )
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token: newToken })).status).toBe(200)
    })

    it('answers the same, and sends nothing, for an unknown, verified or other-tenant address', async () => {
      const verified = await createUser({ tenant: tenantA })
      const otherTenant = newEmail('seeker')
      await register(tenantB, otherTenant)
      sent.length = 0

      const answers = [
        await resend(tenantA, newEmail('nobody')),
        await resend(tenantA, verified),
        await resend(tenantA, otherTenant),
      ]

      expect(answers.map((answer) => [answer.status, answer.body])).toEqual([
        [202, { ok: true }],
        [202, { ok: true }],
        [202, { ok: true }],
      ])
      expect(sent).toHaveLength(0)
    })

    it('does not send a second link within a minute', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      sent.length = 0

      expect((await resend(tenantA, email)).status).toBe(202)
      expect(sent).toHaveLength(0)

      await backdate(email, 2 * 60_000)
      expect((await resend(tenantA, email)).status).toBe(202)
      expect(sent).toHaveLength(1)
    })

    it('sends a new link when the address registers again after the old one expired', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      await backdate(email, 9 * DAY)
      sent.length = 0

      expect((await register(tenantA, email)).status).toBe(202)
      expect(sent).toHaveLength(1)
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token: lastToken() })).status).toBe(200)
    })

    it('needs Turnstile, a site key, an email and the rate limit', async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      await backdate(email, 2 * DAY)
      sent.length = 0

      const bot = await resend(tenantA, email, { 'cf-turnstile-response': 'bad' })
      expect(bot.status).toBe(400)
      expect(bot.body.error.code).toBe('turnstile_failed')
      expect((await post(tenantA, 'resend-verification', { 'cf-turnstile-response': 'ok' })).status).toBe(400)
      const keyless = await call('POST', tenantA.slug, 'resend-verification', {
        body: { email, 'cf-turnstile-response': 'ok' },
      })
      expect(keyless.status).toBe(401)
      expect(sent).toHaveLength(0)

      limiter = createMemoryRateLimiter({ limit: 2, windowMs: 60_000 })
      const statuses: number[] = []
      for (let attempt = 0; attempt < 4; attempt++) statuses.push((await resend(tenantA, email)).status)
      expect(statuses).toEqual([202, 202, 429, 429])
    })
  })

  describe("Payload's own auth routes are no way round the site endpoints (PJ-150) @S-410", () => {
    const native = async (
      method: 'GET' | 'POST',
      path: string,
      body?: unknown,
      headers: Record<string, string> = {},
    ) => {
      const response = await handleEndpoints({
        config,
        payloadInstanceCacheKey: INSTANCE_KEY,
        request: new Request(
          `http://localhost/api/users/${path}`,
          method === 'GET'
            ? { headers, method }
            : {
                body: body === undefined ? undefined : JSON.stringify(body),
                headers: { 'content-type': 'application/json', ...headers },
                method,
              },
        ),
      })

      return { body: (await response.json().catch(() => ({}))) as Record<string, any>, status: response.status }
    }

    // Cloudflare's header: the only visitor address these routes trust (no site key is presented).
    const nativeLogin = (email: string, password = PASSWORD, ip = '203.0.113.50') =>
      native('POST', 'login', { email, password }, { 'cf-connecting-ip': ip })

    it('refuses a seeker and an employer, with the same answer as a wrong password', async () => {
      const seeker = await createUser({ tenant: tenantA })
      const employer = await createUser({ role: 'employer', tenant: tenantA })

      // The site endpoint works for both, so the credentials are right.
      expect((await login(tenantA, seeker)).status).toBe(200)
      expect((await login(tenantA, employer)).status).toBe(200)

      const wrong = await nativeLogin(seeker, 'not the password')
      for (const email of [seeker, employer]) {
        const result = await nativeLogin(email)
        expect(result.status).toBe(401)
        expect(result.body).toEqual(wrong.body)
        expect(result.body.token).toBeUndefined()
      }
    })

    it('keeps admin sign-in working for staff and super admins', async () => {
      const staff = await createUser({ role: 'tenant-admin', tenant: tenantA })
      const editor = await createUser({ role: 'editor', tenant: tenantA })
      const boss = newEmail('boss')
      await payload.create({
        collection: 'users',
        data: { email: boss, password: PASSWORD, role: 'super-admin' } as never,
        overrideAccess: true,
      })

      for (const email of [staff, editor, boss]) {
        const result = await nativeLogin(email)
        expect(result.status, email).toBe(200)
        expect(typeof result.body.token).toBe('string')
        expect(result.body.user.email).toBe(email)
      }

      // A wrong password is still Payload's own refusal.
      expect((await nativeLogin(staff, 'not the password')).status).toBe(401)
    })

    it('sends no reset email to a site account, and still sends the admin one', async () => {
      const seeker = await createUser({ tenant: tenantA })
      const staff = await createUser({ role: 'tenant-admin', tenant: tenantA })
      sent.length = 0

      const refused = await native('POST', 'forgot-password', { email: seeker })
      expect(refused.status).toBe(200)
      expect(sent).toHaveLength(0)

      const allowed = await native('POST', 'forgot-password', { email: staff })
      expect(allowed.status).toBe(200)
      expect(sent).toHaveLength(1)
      expect(sent[0]!.to).toBe(staff)
    })

    it("does not let Payload's reset route change a site account's password", async () => {
      const seeker = await createUser({ tenant: tenantA })
      await forgot(tenantA, seeker)
      const token = lastToken()

      const result = await native('POST', 'reset-password', { password: 'brand new password', token })
      expect(result.status).toBe(403)
      expect((await login(tenantA, seeker, 'brand new password')).status).toBe(401)

      // The site's own flow still spends the token.
      expect((await reset(tenantA, token, 'brand new password')).status).toBe(200)
      expect((await login(tenantA, seeker, 'brand new password')).status).toBe(200)
    })

    it("does not let Payload's verify route confirm a site account, with or without a body (PJ-150)", async () => {
      const email = newEmail('seeker')
      await register(tenantA, email)
      const token = lastToken()
      const verified = async () =>
        ((await payload.db.findOne({ collection: 'users', where: { email: { equals: email } } })) as any)._verified

      for (const body of [undefined, {}, { password: PASSWORD }]) {
        const result = await native('POST', `verify/${token}`, body)
        expect(result.status).toBe(403)
      }
      expect(await verified()).toBe(false)

      // An expired link is no way round the seven days either.
      const user = (await payload.db.findOne({ collection: 'users', where: { email: { equals: email } } })) as any
      await payload.db.updateOne({
        id: user.id,
        collection: 'users',
        data: { verificationSentAt: new Date(Date.now() - 9 * 24 * 60 * 60 * 1000).toISOString() },
        returning: false,
      })
      expect((await native('POST', `verify/${token}`)).status).toBe(403)
      expect(await verified()).toBe(false)

      // The site is the only way, and it says the link expired.
      expect((await post(tenantA, 'verify-email', { password: PASSWORD, token })).body.error.code).toBe('token_expired')
    })

    it("lets Payload's verify route confirm an admin user", async () => {
      const staff = await createUser({ role: 'tenant-admin', tenant: tenantA })
      const user = (await payload.db.findOne({ collection: 'users', where: { email: { equals: staff } } })) as any
      await payload.db.updateOne({
        id: user.id,
        collection: 'users',
        data: { _verificationToken: 'admin-verify-token', _verified: false },
        returning: false,
      })

      expect((await native('POST', 'verify/admin-verify-token')).status).toBe(200)
      const after = (await payload.db.findOne({ collection: 'users', where: { email: { equals: staff } } })) as any
      expect(after._verified).toBe(true)
    })

    it('rate limits the routes per address and per visitor, for everyone', async () => {
      const seeker = await createUser({ tenant: tenantA })
      const staff = await createUser({ role: 'tenant-admin', tenant: tenantA })
      limiter = createMemoryRateLimiter({ limit: 3, windowMs: 60_000 })

      // One address from many visitors.
      const byAddress: number[] = []
      for (let attempt = 0; attempt < 5; attempt++) {
        byAddress.push((await nativeLogin(staff, 'guess', `198.51.100.${attempt}`)).status)
      }
      expect(byAddress).toEqual([401, 401, 401, 429, 429])

      // One visitor, many addresses.
      limiter = createMemoryRateLimiter({ limit: 3, windowMs: 60_000 })
      const byVisitor: number[] = []
      for (let attempt = 0; attempt < 5; attempt++) {
        byVisitor.push((await nativeLogin(attempt % 2 ? seeker : newEmail('x'), 'guess', '198.51.100.99')).status)
      }
      expect(byVisitor).toEqual([401, 401, 401, 429, 429])

      limiter = createMemoryRateLimiter({ limit: 1, windowMs: 60_000 })
      expect((await native('POST', 'forgot-password', { email: seeker })).status).toBe(200)
      const limited = await native('POST', 'forgot-password', { email: seeker })
      expect(limited.status).toBe(429)
    })

    it('ignores x-end-user-ip, which anyone can rotate, and limits reset and verify by visitor and token', async () => {
      limiter = createMemoryRateLimiter({ limit: 3, windowMs: 60_000 })

      // One visitor guessing tokens, each request claiming to be someone else.
      const guesses: number[] = []
      for (let attempt = 0; attempt < 5; attempt++) {
        guesses.push(
          (
            await native(
              'POST',
              `verify/guess-${attempt}`,
              undefined,
              { 'cf-connecting-ip': '192.0.2.10', [END_USER_IP_HEADER]: `10.0.0.${attempt}` },
            )
          ).status,
        )
      }
      expect(guesses).toEqual([403, 403, 403, 429, 429])

      // The same token from many visitors is counted too.
      limiter = createMemoryRateLimiter({ limit: 3, windowMs: 60_000 })
      const sameToken: number[] = []
      for (let attempt = 0; attempt < 5; attempt++) {
        sameToken.push(
          (
            await native(
              'POST',
              'reset-password',
              { password: 'brand new password', token: 'one-token' },
              { 'cf-connecting-ip': `192.0.2.${attempt + 20}` },
            )
          ).status,
        )
      }
      expect(sameToken.slice(3)).toEqual([429, 429])
    })

    it('does not share a budget with the site endpoints', async () => {
      const seeker = await createUser({ tenant: tenantA })
      limiter = createMemoryRateLimiter({ limit: 1, windowMs: 60_000 })

      expect((await login(tenantA, seeker, PASSWORD, { ip: '203.0.113.77' })).status).toBe(200)
      expect((await nativeLogin(seeker, PASSWORD, '203.0.113.77')).status).toBe(401)
    })

    it('still lets Payload create users only for a super admin', async () => {
      const result = await native('POST', '', { email: newEmail('x'), password: PASSWORD })
      expect([401, 403]).toContain(result.status)
    })
  })
})
