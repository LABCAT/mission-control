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
import { OWNER_ASKS_PER_DAY } from './employer-signup'

import {
  accountUserHooks,
  adminPanelAccess,
  auditLogCollection,
  adjustCredits,
  balanceFor,
  createMemoryRateLimiter,
  END_USER_IP_HEADER,
  generateSiteKey,
  globalRoleOptions,
  isSuperAdmin,
  MAX_OPEN_INVITES,
  MERGE_CSRF_HEADER,
  mergeOrganisations,
  PAYLOAD_JOBS_TENANT_COLLECTIONS,
  payloadJobs,
  superAdminAccess,
  tenantRoleOptions,
  type RateLimiter,
  type SignInEmailDoc,
} from './index'

const databaseUrl = process.env.TEST_DATABASE_URL
const SCHEMA = 'employer_signup_test'
const INSTANCE_KEY = 'employer-signup-test'

type Mail = { doc: Record<string, any>; event: string; to: string }

const codes: SignInEmailDoc[] = []
const mails: Mail[] = []
const transport: { subject?: string; to?: string }[] = []
let failNotifications = false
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
type Doc = Record<string, any> & { id: number }

let payload: Payload
let config: SanitizedConfig
const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
let tenantA: Tenant
let tenantB: Tenant
let counter = 0
const system = { overrideAccess: true } as const

const newEmail = (label: string) => `${label}-${++counter}-${runId}@example.invalid`
const newName = (label: string) => `${label} ${++counter} ${runId}`

const createTenant = async (name: string, domain: string): Promise<Tenant> => {
  const slug = `${name}-${runId}`
  const tenant = (await payload.create({
    collection: 'tenants',
    data: {
      name,
      slug,
      domains: [{ domain }],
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
    ...system,
  })) as unknown as { id: number }
  const { key, keyHash } = await generateSiteKey()

  await payload.create({ collection: 'site-keys', data: { keyHash, label: name, tenant: tenant.id }, ...system })

  return { id: tenant.id, key, slug }
}

type CallOptions = { body?: unknown; ip?: string; key?: null | string; token?: string }

const call = async (method: 'GET' | 'POST', tenant: string, path: string, { body, ip, key, token }: CallOptions = {}) => {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (key) headers.set('x-site-key', key)
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (ip) headers.set(END_USER_IP_HEADER, ip)

  const response = await handleEndpoints({
    config,
    payloadInstanceCacheKey: INSTANCE_KEY,
    request: new Request(
      `http://localhost/api/tenants/${tenant}/${path}`,
      method === 'GET' ? { headers, method } : { body: body === undefined ? undefined : JSON.stringify(body), headers, method },
    ),
  })

  return { body: (await response.json()) as Record<string, any>, response, status: response.status }
}

const post = (tenant: Tenant, path: string, body: unknown, options: CallOptions = {}) =>
  call('POST', tenant.slug, path, { key: tenant.key, ...options, body })
const get = (tenant: Tenant, path: string, options: CallOptions = {}) =>
  call('GET', tenant.slug, path, { key: tenant.key, ...options })

const signUp = (tenant: Tenant, extra: Record<string, unknown> = {}, options: CallOptions = {}) =>
  post(
    tenant,
    'employer-signup',
    {
      'cf-turnstile-response': 'ok',
      email: newEmail('owner'),
      firstName: 'Ada',
      lastName: 'Lovelace',
      organisationName: newName('Org'),
      ...extra,
    },
    options,
  )

const lastCode = () => codes.at(-1)!.code
const mailsOf = (event: string) => mails.filter((mail) => mail.event === event)
const lastMail = (event: string) => mailsOf(event).at(-1)!

const userByEmail = async (email: string): Promise<Doc | undefined> =>
  (await payload.find({ collection: 'users', depth: 0, limit: 1, where: { email: { equals: email } }, ...system }))
    .docs[0] as Doc | undefined

const orgByName = async (name: string): Promise<Doc | undefined> =>
  (await payload.find({ collection: 'organisations', depth: 0, limit: 1, where: { name: { equals: name } }, ...system }))
    .docs[0] as Doc | undefined

/** Sign up and verify: an owner with a session, as the form and the emailed code give. */
const ownerOf = async (tenant: Tenant, extra: Record<string, unknown> = {}) => {
  const email = newEmail('owner')
  const organisationName = (extra.organisationName as string | undefined) ?? newName('Org')
  const result = await signUp(tenant, { email, ...extra, organisationName })
  expect(result.status).toBe(202)

  const verified = await post(tenant, 'account/sign-in/verify', { code: lastCode(), email })
  expect(verified.status).toBe(200)

  return {
    email,
    organisation: (await orgByName(organisationName))!,
    organisationName,
    token: verified.body.token as string,
    user: (await userByEmail(email))!,
  }
}

const tokenOf = (link: string): string => new URL(link).searchParams.get('token')!

describe('employer sign-up (PJ-29)', () => {
  beforeAll(async () => {
    if (!databaseUrl) {
      throw new Error('Set TEST_DATABASE_URL to a disposable Postgres database before running integration tests')
    }

    config = await buildConfig({
      admin: { user: 'users' },
      auth: { passwordHashIterations: 100000 },
      collections: [Users, Tenants, SiteKeys, auditLogCollection()],
      db: postgresAdapter({
        pool: { connectionString: databaseUrl, max: 10 },
        push: true,
        schemaName: SCHEMA,
      }),
      email: () => ({
        name: 'test',
        defaultFromAddress: 'default@example.invalid',
        defaultFromName: 'Default',
        sendEmail: async (message: any) => {
          transport.push(message)
        },
      }),
      plugins: [
        payloadJobs({
          accountAuth: {
            rateLimiter: () => limiter,
            sendEmail: async (_event, doc) => {
              codes.push(doc)
            },
            sendNotification: async (event, doc, { to }) => {
              if (failNotifications) throw new Error('mail is down')
              mails.push({ doc, event, to })
            },
            turnstile: {
              secret: () => 'test-secret-key',
              verify: async ({ token }) => ({ success: token === 'ok' }),
            },
          },
          tenancy: 'multi',
        }),
        multiTenantPlugin({
          collections: Object.fromEntries(PAYLOAD_JOBS_TENANT_COLLECTIONS.map((slug) => [slug, {}])),
          tenantsArrayField: {
            rowFields: [
              { name: 'role', type: 'select', required: true, options: tenantRoleOptions, saveToJWT: true },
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

  beforeEach(async () => {
    codes.length = 0
    mails.length = 0
    transport.length = 0
    failNotifications = false
    limiter = createMemoryRateLimiter({ limit: 1000, windowMs: 60_000 })
    for (const tenant of [tenantA, tenantB]) {
      // An empty group would keep what an earlier test set, so say every default out loud.
      await payload.update({
        collection: 'tenants',
        data: {
          employerSignup: {
            allowMembers: true,
            blockDisposableEmails: true,
            defaultKind: 'employer',
            duplicateHandling: 'flag-and-ask',
            extraDisposableDomains: '',
            inviteDays: 7,
            joinRequestDays: 14,
          },
        } as never,
        id: tenant.id,
        ...system,
      })
    }
  })

  afterAll(async () => {
    if (!payload) return

    await payload.db.drizzle.execute(sql.raw(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`))
    await payload.destroy()
  })

  describe('the sign-up', () => {
    it('creates the user and the organisation together, with the user as owner @S-391', async () => {
      const email = newEmail('owner')
      const organisationName = newName('Brewing')
      const result = await signUp(tenantA, { email, kind: 'agency', organisationName })

      expect(result.status).toBe(202)
      expect(result.body).toEqual({ expiresInMinutes: 15, ok: true, resendAfterSeconds: 30 })

      const user = (await userByEmail(email))!
      const organisation = (await orgByName(organisationName))!

      expect(organisation).toMatchObject({ possibleDuplicate: false, tenant: tenantA.id, type: 'agency' })
      expect(user).toMatchObject({ organisation: organisation.id, organisationRole: 'owner', role: 'user' })
      expect(user.tenants).toEqual([expect.objectContaining({ role: 'employer', tenant: tenantA.id })])
      expect(user._verified).toBe(false)
      // The purchase switches start where the decision of 19 Nov puts them.
      expect(user).toMatchObject({ canBuy: false, useCredits: true })
    })

    it('asks the one question and defaults to employer @S-391', async () => {
      const organisationName = newName('Default')
      await signUp(tenantA, { organisationName })

      expect((await orgByName(organisationName))!.type).toBe('employer')

      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { defaultKind: 'agency' } } as never,
        id: tenantB.id,
        ...system,
      })
      const other = newName('Other')
      await signUp(tenantB, { organisationName: other })
      expect((await orgByName(other))!.type).toBe('agency')

      const bad = await signUp(tenantA, { kind: 'charity' })
      expect(bad.status).toBe(400)
    })

    it('sends one sign-in code that verifies the address and signs the owner in @S-391', async () => {
      const email = newEmail('owner')
      await signUp(tenantA, { email })

      expect(codes).toHaveLength(1)
      expect(codes[0]!.to).toBe(email)

      const wrong = await post(tenantA, 'account/sign-in/verify', { code: '000000', email })
      expect(wrong.status).toBe(400)

      const verified = await post(tenantA, 'account/sign-in/verify', { code: lastCode(), email })
      expect(verified.status).toBe(200)
      expect(verified.body.token).toBeTruthy()
      expect((await userByEmail(email))!._verified).toBe(true)

      const me = await get(tenantA, 'account/me', { token: verified.body.token })
      expect(me.status).toBe(200)
    })

    it('answers the same for an address that already has an account, and creates nothing @S-391', async () => {
      const first = await ownerOf(tenantA)
      codes.length = 0

      const before = (await payload.count({ collection: 'organisations', ...system })).totalDocs
      const repeat = await signUp(tenantA, { email: first.email })

      expect(repeat.status).toBe(202)
      expect(repeat.body).toEqual({ expiresInMinutes: 15, ok: true, resendAfterSeconds: 30 })
      expect((await payload.count({ collection: 'organisations', ...system })).totalDocs).toBe(before)
      // The existing owner gets a sign-in code, which is all a repeat sign-up can mean.
      expect(codes).toHaveLength(1)
      expect(codes[0]!.to).toBe(first.email)
    })

    it('rolls the organisation back if the user cannot be created', async () => {
      const organisationName = newName('Rollback')
      const result = await signUp(tenantA, { firstName: 'x'.repeat(100), organisationName, email: 'not-an-email' })
      expect(result.status).toBe(400)
      expect(await orgByName(organisationName)).toBeUndefined()
    })

    it('answers a bot like a person and creates nothing @S-391', async () => {
      const email = newEmail('bot')
      const organisationName = newName('Bot')
      const result = await signUp(tenantA, { email, organisationName, 'rp-website': 'http://spam.example' })

      expect(result.status).toBe(202)
      expect(await userByEmail(email)).toBeUndefined()
      expect(await orgByName(organisationName)).toBeUndefined()
      expect(codes).toHaveLength(0)
    })

    it('needs Turnstile @S-391', async () => {
      const email = newEmail('owner')
      const missing = await post(tenantA, 'employer-signup', { email, organisationName: newName('T') })
      expect(missing.status).toBe(400)
      expect(missing.body.error.code).toBe('turnstile_failed')

      const failed = await signUp(tenantA, { email, 'cf-turnstile-response': 'nope' })
      expect(failed.status).toBe(400)
      expect(await userByEmail(email)).toBeUndefined()
    })

    it('needs a site key for this tenant', async () => {
      const result = await signUp(tenantA, {}, { key: tenantB.key })
      expect(result.status).toBe(403)

      const none = await signUp(tenantA, {}, { key: null })
      expect(none.status).toBe(401)
    })

    it('limits sign-ups per address and per visitor IP with Retry-After @S-391', async () => {
      limiter = createMemoryRateLimiter({ limit: 2, windowMs: 60_000 })
      const email = newEmail('limited')

      expect((await signUp(tenantA, { email }, { ip: '203.0.113.7' })).status).toBe(202)
      expect((await signUp(tenantA, { email }, { ip: '203.0.113.8' })).status).toBe(202)
      const third = await signUp(tenantA, { email }, { ip: '203.0.113.9' })
      expect(third.status).toBe(429)
      expect(third.response.headers.get('retry-after')).toBe('60')

      // The same visitor with other addresses hits the per-IP key.
      limiter = createMemoryRateLimiter({ limit: 2, windowMs: 60_000 })
      await signUp(tenantA, {}, { ip: '198.51.100.1' })
      await signUp(tenantA, {}, { ip: '198.51.100.1' })
      expect((await signUp(tenantA, {}, { ip: '198.51.100.1' })).status).toBe(429)
    })

    it('refuses disposable domains, and the tenant can add its own @S-391', async () => {
      const email = `someone-${runId}@mailinator.com`
      const refused = await signUp(tenantA, { email })

      expect(refused.status).toBe(400)
      expect(refused.body.error.code).toBe('disposable_email')
      expect(await userByEmail(email)).toBeUndefined()

      const custom = `x-${runId}@throwaway.example`
      expect((await signUp(tenantA, { email: custom })).status).toBe(202)

      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { extraDisposableDomains: 'throwaway.example' } } as never,
        id: tenantA.id,
        ...system,
      })
      expect((await signUp(tenantA, { email: `y-${runId}@throwaway.example` })).status).toBe(400)

      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { blockDisposableEmails: false } } as never,
        id: tenantA.id,
        ...system,
      })
      expect((await signUp(tenantA, { email: `z-${runId}@mailinator.com` })).status).toBe(202)
    })

    it('keeps the same name on another tenant as a separate organisation, with no flag @S-391', async () => {
      const organisationName = newName('Shared')
      await signUp(tenantA, { organisationName })
      await signUp(tenantB, { organisationName })

      const { docs } = await payload.find({
        collection: 'organisations',
        depth: 0,
        where: { name: { equals: organisationName } },
        ...system,
      })
      expect(docs).toHaveLength(2)
      expect(docs.map((doc) => (doc as Doc).possibleDuplicate)).toEqual([false, false])
    })
  })

  describe('duplicates', () => {
    it('accepts a name in a non-Latin script, and flags only the same name @S-062', async () => {
      await ownerOf(tenantA, { organisationName: '日本' })
      mails.length = 0

      const other = await signUp(tenantA, { email: newEmail('other'), organisationName: '中国' })
      expect(other.status).toBe(202)
      expect((await orgByName('中国'))!.possibleDuplicate).toBeFalsy()
      expect(mailsOf('organisation-possible-duplicate')).toHaveLength(0)

      const same = await signUp(tenantA, { email: newEmail('same'), organisationName: '日 本' })
      expect(same.status).toBe(202)
      expect((await orgByName('日 本'))!.possibleDuplicate).toBe(true)
    })

    it('accepts a name of only symbols and never calls two of them duplicates @S-062', async () => {
      for (const name of ['!!!', '???']) {
        const result = await signUp(tenantA, { email: newEmail('sym'), organisationName: name })
        expect(result.status).toBe(202)
      }

      expect((await orgByName('???'))!.possibleDuplicate).toBeFalsy()
    })

    it('never blocks: a name match creates the organisation, flagged, and asks the existing owner @S-062', async () => {
      const existing = await ownerOf(tenantA, { organisationName: 'Vanuatu Brewing Ltd' })
      mails.length = 0

      const email = newEmail('newcomer')
      const result = await signUp(tenantA, { email, firstName: 'Bo', organisationName: '  vanuatu  BREWING ' })

      expect(result.status).toBe(202)

      const duplicate = (await orgByName('vanuatu BREWING'))!
      expect(duplicate.possibleDuplicate).toBe(true)
      expect((await userByEmail(email))).toMatchObject({ organisation: duplicate.id, organisationRole: 'owner' })
      expect((await orgByName('Vanuatu Brewing Ltd'))!.possibleDuplicate).toBe(false)

      // One email each: the join request to the existing owner, the notice to the site admin.
      expect(mailsOf('organisation-join-request')).toHaveLength(1)
      const request = lastMail('organisation-join-request')
      expect(request.to).toBe(existing.email)
      expect(request.doc).toMatchObject({
        organisationName: 'Vanuatu Brewing Ltd',
        requesterEmail: email,
        requesterName: 'Bo Lovelace',
      })
      expect(request.doc.approveLink).toMatch(/^https:\/\/alpha\.example\.test\/account\/join-request\?/)
      expect(request.doc.approveLink).toContain('decision=approve')
      expect(request.doc.denyLink).toContain('decision=deny')
      expect(mailsOf('organisation-possible-duplicate')).toHaveLength(1)
      expect(lastMail('organisation-possible-duplicate').to).toBe('admin@alpha.example.test')
      // The newcomer's own sign-in code still goes out.
      expect(codes.at(-1)!.to).toBe(email)
    })

    it('asks one owner at most a few times a day, however many sign-ups name the organisation (PJ-144) @S-401', async () => {
      const existing = await ownerOf(tenantA, { organisationName: 'Port Vila Bakery' })
      mails.length = 0

      for (let attempt = 0; attempt < OWNER_ASKS_PER_DAY + 2; attempt += 1) {
        const result = await signUp(tenantA, { email: newEmail('copy'), organisationName: 'Port Vila Bakery' })
        expect(result.status).toBe(202)
      }

      expect(mailsOf('organisation-join-request')).toHaveLength(OWNER_ASKS_PER_DAY)
      expect(mailsOf('organisation-join-request').every((mail) => mail.to === existing.email)).toBe(true)
    })

    it('only matches inside the tenant @S-062', async () => {
      await ownerOf(tenantB, { organisationName: 'Island Hotel' })
      mails.length = 0

      await signUp(tenantA, { organisationName: 'Island Hotel' })
      expect((await orgByName('Island Hotel'))!.possibleDuplicate).toBe(false)
      expect(mailsOf('organisation-join-request')).toHaveLength(0)
    })

    it('can flag only, or not look for duplicates, per tenant @S-062', async () => {
      await ownerOf(tenantA, { organisationName: 'Flag Only Hotel' })
      mails.length = 0

      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { duplicateHandling: 'flag' } } as never,
        id: tenantA.id,
        ...system,
      })
      const flagged = newName('Flag Only Hotel')
      await signUp(tenantA, { organisationName: 'FLAG only hotel' })
      void flagged
      expect(mailsOf('organisation-join-request')).toHaveLength(0)
      expect(mailsOf('organisation-possible-duplicate')).toHaveLength(1)

      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { duplicateHandling: 'off' } } as never,
        id: tenantA.id,
        ...system,
      })
      mails.length = 0
      const email = newEmail('off')
      expect((await signUp(tenantA, { email, organisationName: 'Flag Only Hotel' })).status).toBe(202)
      const user = (await userByEmail(email))!
      const org = (await payload.findByID({ collection: 'organisations', id: user.organisation, ...system })) as Doc
      expect(org.possibleDuplicate).toBe(false)
      expect(mails).toHaveLength(0)
    })

    it('still signs the person up when the emails cannot be sent @S-062', async () => {
      await ownerOf(tenantA, { organisationName: 'Mail Down Hotel' })
      failNotifications = true

      const email = newEmail('down')
      const result = await signUp(tenantA, { email, organisationName: 'Mail Down Hotel' })

      expect(result.status).toBe(202)
      expect(await userByEmail(email)).toBeDefined()
      expect(codes.at(-1)!.to).toBe(email)
    })

    describe('join requests', () => {
      const setup = async () => {
        const existing = await ownerOf(tenantA, { organisationName: newName('Pacific Freight') })
        const job = (await payload.create({
          collection: 'jobs',
          data: { organisation: existing.organisation.id, tenant: tenantA.id, title: 'Driver' },
          ...system,
        })) as Doc
        mails.length = 0

        const newcomerEmail = newEmail('newcomer')
        const name = existing.organisationName.toUpperCase()
        await signUp(tenantA, { email: newcomerEmail, organisationName: name })
        const newcomer = (await userByEmail(newcomerEmail))!
        const duplicate = (await orgByName(name))!
        const newJob = (await payload.create({
          collection: 'jobs',
          data: { organisation: duplicate.id, tenant: tenantA.id, title: 'Cleaner' },
          ...system,
        })) as Doc
        const link = lastMail('organisation-join-request').doc

        return { duplicate, existing, job, link, newJob, newcomer }
      }

      it('approving moves the user and their jobs in, clears the flag, and works once @S-393', async () => {
        const { duplicate, existing, job, link, newJob, newcomer } = await setup()
        const token = tokenOf(link.approveLink)

        // Opening the link does nothing: only the POST from the page's button counts.
        expect((await userByEmail(newcomer.email))!.organisation).toBe(duplicate.id)

        const approved = await post(tenantA, 'organisation/join-requests/respond', { decision: 'approve', token })
        expect(approved.status).toBe(200)
        expect(approved.body).toMatchObject({ decision: 'approve', ok: true })

        expect(await userByEmail(newcomer.email)).toMatchObject({
          organisation: existing.organisation.id,
          organisationRole: 'member',
        })
        expect((await payload.findByID({ collection: 'jobs', id: newJob.id, depth: 0, ...system }) as Doc).organisation).toBe(
          existing.organisation.id,
        )
        expect((await payload.findByID({ collection: 'jobs', id: job.id, depth: 0, ...system }) as Doc).organisation).toBe(
          existing.organisation.id,
        )
        expect(await payload.findByID({ collection: 'organisations', id: duplicate.id, depth: 0, ...system })).toMatchObject({
          mergedInto: existing.organisation.id,
          possibleDuplicate: false,
        })
        // The existing owner is still the owner.
        expect(await userByEmail(existing.email)).toMatchObject({ organisationRole: 'owner' })

        const again = await post(tenantA, 'organisation/join-requests/respond', { decision: 'approve', token })
        expect(again.status).toBe(400)
        expect(again.body.error.code).toBe('invalid_token')
      })

      it('denying changes nothing but keeps the flag for a site manager @S-393', async () => {
        const { duplicate, link, newcomer } = await setup()

        const denied = await post(tenantA, 'organisation/join-requests/respond', {
          decision: 'deny',
          token: tokenOf(link.denyLink),
        })
        expect(denied.status).toBe(200)

        expect(await userByEmail(newcomer.email)).toMatchObject({ organisation: duplicate.id })
        expect((await payload.findByID({ collection: 'organisations', id: duplicate.id, depth: 0, ...system }) as Doc))
          .toMatchObject({ possibleDuplicate: true })

        // The same link cannot then approve.
        const late = await post(tenantA, 'organisation/join-requests/respond', {
          decision: 'approve',
          token: tokenOf(link.approveLink),
        })
        expect(late.status).toBe(400)
      })

      it('refuses a token from another tenant without spending it @S-393', async () => {
        const { link, newcomer, duplicate } = await setup()
        const token = tokenOf(link.approveLink)

        const wrong = await post(tenantB, 'organisation/join-requests/respond', { decision: 'approve', token })
        expect(wrong.status).toBe(400)
        expect((await userByEmail(newcomer.email))!.organisation).toBe(duplicate.id)

        const right = await post(tenantA, 'organisation/join-requests/respond', { decision: 'approve', token })
        expect(right.status).toBe(200)
      })

      it('refuses an expired request, an unknown token and a bad decision @S-393', async () => {
        const { link } = await setup()
        const token = tokenOf(link.approveLink)

        expect((await post(tenantA, 'organisation/join-requests/respond', { decision: 'approve', token: 'f'.repeat(64) })).status).toBe(400)
        expect((await post(tenantA, 'organisation/join-requests/respond', { decision: 'maybe', token })).status).toBe(400)

        const keys = await payload.kv.keys()
        const key = keys.find((entry) => entry.startsWith('mc:org-request:join-request:'))!
        const record = (await payload.kv.get<Record<string, any>>(key))!
        await payload.kv.set(key, { ...record, expiresAt: Date.now() - 1000 })

        expect((await post(tenantA, 'organisation/join-requests/respond', { decision: 'approve', token })).status).toBe(400)
      })
    })
  })

  describe('invites and members', () => {
    const invite = (tenant: Tenant, token: string, body: Record<string, unknown>) =>
      post(tenant, 'organisation/invites', body, { token })

    it('lets an owner invite a colleague, who joins as a member of that organisation only @S-392 @S-108', async () => {
      const owner = await ownerOf(tenantA)
      const email = newEmail('colleague')

      const created = await invite(tenantA, owner.token, { email })
      expect(created.status).toBe(201)
      expect(created.body.emailSent).toBe(true)
      expect(created.body.invite).toMatchObject({ canBuy: false, email, useCredits: true })
      expect(mailsOf('organisation-invite')).toHaveLength(1)

      const mail = lastMail('organisation-invite')
      expect(mail.to).toBe(email)
      expect(mail.doc.organisationName).toBe(owner.organisationName)
      expect(mail.doc.inviteLink).toMatch(/^https:\/\/alpha\.example\.test\/account\/accept-invite\?token=[a-f0-9]{64}$/)

      const accepted = await post(tenantA, 'organisation/invites/accept', {
        firstName: 'Cy',
        password: 'correct horse battery',
        token: tokenOf(mail.doc.inviteLink),
      })
      expect(accepted.status).toBe(200)
      expect(accepted.body.organisation).toBe(owner.organisation.id)
      expect(accepted.body.token).toBeTruthy()

      // The invite confirms the address, so the new user gets one welcome email (S-108).
      const welcomes = transport.filter((message) => message.to === email && (message.subject ?? '').startsWith('Welcome to '))
      expect(welcomes).toHaveLength(1)

      const member = (await userByEmail(email))!
      expect(member).toMatchObject({
        _verified: true,
        canBuy: false,
        firstName: 'Cy',
        organisation: owner.organisation.id,
        organisationRole: 'member',
        useCredits: true,
      })
      expect(member.tenants).toEqual([expect.objectContaining({ role: 'employer', tenant: tenantA.id })])

      // Signed in, and the password they set works.
      expect((await get(tenantA, 'account/me', { token: accepted.body.token })).status).toBe(200)
      expect((await post(tenantA, 'account/login', { email, password: 'correct horse battery' })).status).toBe(200)

      // Spent once.
      const again = await post(tenantA, 'organisation/invites/accept', { token: tokenOf(mail.doc.inviteLink) })
      expect(again.status).toBe(400)
    })

    it('replaces a password chosen before the address was proven when the invite confirms it (PJ-144) @S-401', async () => {
      const owner = await ownerOf(tenantA)
      const email = newEmail('prechosen')
      // An unverified employer with no organisation yet, whose password someone else chose.
      await payload.create({
        collection: 'users',
        context: { missionControlAccountSignup: true },
        data: { email, password: 'chosen by a stranger', role: 'user', tenants: [{ role: 'employer', tenant: tenantA.id }] } as never,
        disableVerificationEmail: true,
        ...system,
      })

      await invite(tenantA, owner.token, { email })
      const accepted = await post(tenantA, 'organisation/invites/accept', { token: tokenOf(lastMail('organisation-invite').doc.inviteLink) })
      expect(accepted.status).toBe(200)

      await expect(
        payload.login({ collection: 'users', data: { email, password: 'chosen by a stranger' }, overrideAccess: true }),
      ).rejects.toThrow()
    })

    it('is for owners only, never for a member or a signed-out visitor @S-392', async () => {
      const owner = await ownerOf(tenantA)
      await invite(tenantA, owner.token, { email: newEmail('member') })
      const member = await acceptAs(tenantA, owner.token)

      expect((await invite(tenantA, member.token, { email: newEmail('x') })).status).toBe(403)
      expect((await get(tenantA, 'organisation/members', { token: member.token })).status).toBe(403)
      expect((await post(tenantA, 'organisation/invites', { email: newEmail('x') })).status).toBe(401)
    })

    it('sets the member’s purchase switches at invite time and later @S-392', async () => {
      const owner = await ownerOf(tenantA)
      const email = newEmail('buyer')
      await invite(tenantA, owner.token, { canBuy: true, email, useCredits: false })
      await post(tenantA, 'organisation/invites/accept', { token: tokenOf(lastMail('organisation-invite').doc.inviteLink) })

      const member = (await userByEmail(email))!
      expect(member).toMatchObject({ canBuy: true, useCredits: false })

      const changed = await post(tenantA, `organisation/members/${member.id}/permissions`, { canBuy: false, useCredits: true }, { token: owner.token })
      expect(changed.status).toBe(200)
      expect(changed.body.member).toMatchObject({ canBuy: false, role: 'member', useCredits: true })
      expect(await userByEmail(email)).toMatchObject({ canBuy: false, useCredits: true })

      const empty = await post(tenantA, `organisation/members/${member.id}/permissions`, {}, { token: owner.token })
      expect(empty.status).toBe(400)
    })

    it('lists the members and removes one, who keeps no access to the organisation @S-392', async () => {
      const owner = await ownerOf(tenantA)
      const colleague = await acceptAs(tenantA, owner.token)

      const list = await get(tenantA, 'organisation/members', { token: owner.token })
      expect(list.body.members.map((entry: Doc) => entry.email).sort()).toEqual([owner.email, colleague.email].sort())
      expect(list.body.members.find((entry: Doc) => entry.email === owner.email).role).toBe('owner')

      const removed = await post(tenantA, `organisation/members/${colleague.user.id}/remove`, {}, { token: owner.token })
      expect(removed.status).toBe(200)
      expect(await userByEmail(colleague.email)).toMatchObject({ organisation: null, organisationRole: null })
      expect((await get(tenantA, 'organisation/members', { token: owner.token })).body.members).toHaveLength(1)
    })

    it('never lets an owner touch themselves, another owner or another organisation’s members @S-392', async () => {
      const owner = await ownerOf(tenantA)
      const stranger = await ownerOf(tenantA)
      const strangerMember = await acceptAs(tenantA, stranger.token)

      const self = await post(tenantA, `organisation/members/${owner.user.id}/remove`, {}, { token: owner.token })
      expect(self.status).toBe(403)

      const other = await post(tenantA, `organisation/members/${strangerMember.user.id}/remove`, {}, { token: owner.token })
      expect(other.status).toBe(404)
      const otherOwner = await post(tenantA, `organisation/members/${stranger.user.id}/permissions`, { canBuy: true }, { token: owner.token })
      expect(otherOwner.status).toBe(404)
      expect(await userByEmail(strangerMember.email)).toMatchObject({ organisation: stranger.organisation.id })
    })

    it('revokes an invite so its link stops working, and lists the open ones @S-392', async () => {
      const owner = await ownerOf(tenantA)
      const email = newEmail('revoked')
      await invite(tenantA, owner.token, { email })
      const link = lastMail('organisation-invite').doc.inviteLink

      const listed = await get(tenantA, 'organisation/invites', { token: owner.token })
      expect(listed.body.invites).toHaveLength(1)
      expect(JSON.stringify(listed.body)).not.toContain(tokenOf(link))

      const revoked = await post(tenantA, `organisation/invites/${listed.body.invites[0].id}/revoke`, {}, { token: owner.token })
      expect(revoked.status).toBe(200)
      expect((await get(tenantA, 'organisation/invites', { token: owner.token })).body.invites).toHaveLength(0)

      expect((await post(tenantA, 'organisation/invites/accept', { token: tokenOf(link) })).status).toBe(400)
      expect(await userByEmail(email)).toBeUndefined()

      const missing = await post(tenantA, 'organisation/invites/0123456789abcdef/revoke', {}, { token: owner.token })
      expect(missing.status).toBe(404)
    })

    it('does not let one organisation revoke another’s invite @S-392', async () => {
      const first = await ownerOf(tenantA)
      const second = await ownerOf(tenantA)
      await invite(tenantA, first.token, { email: newEmail('x') })
      const id = (await get(tenantA, 'organisation/invites', { token: first.token })).body.invites[0].id

      expect((await post(tenantA, `organisation/invites/${id}/revoke`, {}, { token: second.token })).status).toBe(404)
      expect((await get(tenantA, 'organisation/invites', { token: first.token })).body.invites).toHaveLength(1)
    })

    it('replaces an earlier invite to the same address, so only the newest link works @S-392', async () => {
      const owner = await ownerOf(tenantA)
      const email = newEmail('twice')
      await invite(tenantA, owner.token, { email })
      const first = lastMail('organisation-invite').doc.inviteLink
      await invite(tenantA, owner.token, { email })
      const second = lastMail('organisation-invite').doc.inviteLink

      expect((await post(tenantA, 'organisation/invites/accept', { token: tokenOf(first) })).status).toBe(400)
      expect((await post(tenantA, 'organisation/invites/accept', { token: tokenOf(second) })).status).toBe(200)
    })

    it('caps the open invites and refuses a person already in the organisation @S-392', async () => {
      const owner = await ownerOf(tenantA)

      for (let index = 0; index < MAX_OPEN_INVITES; index++) {
        expect((await invite(tenantA, owner.token, { email: newEmail('bulk') })).status).toBe(201)
      }
      expect((await invite(tenantA, owner.token, { email: newEmail('bulk') })).status).toBe(429)

      const self = await invite(tenantA, owner.token, { email: owner.email })
      expect(self.status).toBe(409)
    })

    it('can be switched off per tenant @S-392', async () => {
      const owner = await ownerOf(tenantA)
      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { allowMembers: false } } as never,
        id: tenantA.id,
        ...system,
      })

      const refused = await invite(tenantA, owner.token, { email: newEmail('x') })
      expect(refused.status).toBe(403)
      expect(refused.body.error.code).toBe('members_disabled')
    })

    it('refuses an invite sent earlier once the site turns member invites off, without spending it @S-392', async () => {
      const owner = await ownerOf(tenantA)
      const email = newEmail('early')
      await invite(tenantA, owner.token, { email })
      const token = tokenOf(lastMail('organisation-invite').doc.inviteLink)

      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { allowMembers: false } } as never,
        id: tenantA.id,
        ...system,
      })

      const refused = await post(tenantA, 'organisation/invites/accept', { token })
      expect(refused.status).toBe(403)
      expect(refused.body.error.code).toBe('members_disabled')
      expect(await userByEmail(email)).toBeUndefined()

      await payload.update({
        collection: 'tenants',
        data: { employerSignup: { allowMembers: true } } as never,
        id: tenantA.id,
        ...system,
      })
      expect((await post(tenantA, 'organisation/invites/accept', { token })).status).toBe(200)
    })

    it('refuses an expired link, another tenant’s link and a dead organisation @S-392', async () => {
      const owner = await ownerOf(tenantA)
      await invite(tenantA, owner.token, { email: newEmail('late') })
      const token = tokenOf(lastMail('organisation-invite').doc.inviteLink)

      expect((await post(tenantB, 'organisation/invites/accept', { token })).status).toBe(400)

      const key = (await payload.kv.keys()).find((entry) => entry.includes(`mc:org-request:invite:${tenantA.id}:${owner.organisation.id}:`))!
      const record = (await payload.kv.get<Record<string, any>>(key))!
      await payload.kv.set(key, { ...record, expiresAt: Date.now() - 1000 })
      expect((await post(tenantA, 'organisation/invites/accept', { token })).status).toBe(400)
    })

    it('does not move a person who already belongs to another organisation @S-392', async () => {
      const first = await ownerOf(tenantA)
      const second = await ownerOf(tenantA)
      await invite(tenantA, first.token, { email: second.email })
      const token = tokenOf(lastMail('organisation-invite').doc.inviteLink)

      const refused = await post(tenantA, 'organisation/invites/accept', { token })
      expect(refused.status).toBe(409)
      expect(await userByEmail(second.email)).toMatchObject({ organisation: second.organisation.id, organisationRole: 'owner' })
    })

    it('sets the invitee’s seeker or other-site account aside rather than changing it @S-392', async () => {
      const owner = await ownerOf(tenantA)
      const email = newEmail('seeker')
      await payload.create({
        collection: 'users',
        data: { email, password: 'correct horse battery', role: 'user', tenants: [{ role: 'seeker', tenant: tenantA.id }] } as never,
        ...system,
      })
      await invite(tenantA, owner.token, { email })

      const refused = await post(tenantA, 'organisation/invites/accept', { token: tokenOf(lastMail('organisation-invite').doc.inviteLink) })
      expect(refused.status).toBe(409)
      expect((await userByEmail(email))!.tenants).toEqual([expect.objectContaining({ role: 'seeker' })])
    })

    it('puts the invite back when the person could not be added, so it can be tried again @S-392', async () => {
      const owner = await ownerOf(tenantA)
      await invite(tenantA, owner.token, { email: newEmail('retry') })
      const token = tokenOf(lastMail('organisation-invite').doc.inviteLink)

      const weak = await post(tenantA, 'organisation/invites/accept', { password: 'short', token })
      expect(weak.status).toBe(400)
      expect((await post(tenantA, 'organisation/invites/accept', { token })).status).toBe(200)
    })

    /** Invite a fresh address as `ownerToken`, accept, and return the new member with a session. */
    const acceptAs = async (tenant: Tenant, ownerToken: string) => {
      const email = newEmail('member')
      await invite(tenant, ownerToken, { email })
      const accepted = await post(tenant, 'organisation/invites/accept', {
        token: tokenOf(lastMail('organisation-invite').doc.inviteLink),
      })
      expect(accepted.status).toBe(200)

      return { email, token: accepted.body.token as string, user: (await userByEmail(email))! }
    }
  })

  describe('merging organisations', () => {
    const createJob = (organisation: number, title: string, extra: Record<string, unknown> = {}) =>
      payload.create({
        collection: 'jobs',
        data: { organisation, tenant: tenantA.id, title, ...extra },
        ...system,
      }) as Promise<Doc>

    const createOrder = (organisation: number) =>
      payload.create({
        collection: 'orders',
        data: {
          currency: 'VUV',
          discount: 0,
          organisation,
          paymentMethod: 'invoice',
          paymentProvider: 'invoice',
          subtotal: 5000,
          tax: 0,
          tenant: tenantA.id,
          total: 5000,
        },
        ...system,
      }) as Promise<Doc>

    const organisationOf = async (collection: 'jobs' | 'orders', id: number) =>
      ((await payload.findByID({ collection, depth: 0, id, ...system })) as Doc).organisation

    const makeOrg = (tenant: number, name: string, extra: Record<string, unknown> = {}) =>
      payload.create({
        collection: 'organisations',
        data: { name, slug: `m-${Math.random().toString(36).slice(2, 10)}`, tenant, ...extra },
        ...system,
      }) as Promise<Doc>

    it('moves jobs, members, orders and credits, clears the flags and writes the audit row @S-064', async () => {
      const target = await ownerOf(tenantA)
      const source = await ownerOf(tenantA)
      await payload.update({ collection: 'organisations', data: { possibleDuplicate: true }, id: source.organisation.id, ...system })
      await payload.update({ collection: 'organisations', data: { possibleDuplicate: true }, id: target.organisation.id, ...system })

      const job = await createJob(source.organisation.id, 'Cook', { companyName: source.organisationName })
      const labelled = await createJob(source.organisation.id, 'Chef', { companyName: 'A client' })
      const order = await createOrder(source.organisation.id)
      await adjustCredits({ delta: 7, note: 'Opening balance', organisation: source.organisation.id, payload })
      await adjustCredits({ delta: 2, note: 'Opening balance', organisation: target.organisation.id, payload })

      const result = await mergeOrganisations({
        actorID: 1,
        payload,
        sourceID: source.organisation.id,
        targetID: target.organisation.id,
      })

      expect(result).toMatchObject({ creditsMoved: 7, jobs: 2, members: 1, orders: 1 })
      expect(await organisationOf('jobs', job.id)).toBe(target.organisation.id)
      expect(await organisationOf('jobs', labelled.id)).toBe(target.organisation.id)
      expect(await organisationOf('orders', order.id)).toBe(target.organisation.id)

      // The company name that was the duplicate's own follows; a client's name stays.
      expect(((await payload.findByID({ collection: 'jobs', id: job.id, depth: 0, ...system })) as Doc).companyName).toBe(target.organisationName)
      expect(((await payload.findByID({ collection: 'jobs', id: labelled.id, depth: 0, ...system })) as Doc).companyName).toBe('A client')

      // The old owner is a member of the target, which keeps its own owner.
      expect(await userByEmail(source.email)).toMatchObject({ organisation: target.organisation.id, organisationRole: 'member' })
      expect(await userByEmail(target.email)).toMatchObject({ organisationRole: 'owner' })

      // The ledger is append-only: the balance moved as a pair of adjustments.
      expect(await balanceFor({ organisation: source.organisation.id, payload })).toBe(0)
      expect(await balanceFor({ organisation: target.organisation.id, payload })).toBe(9)

      const kept = (await payload.findByID({ collection: 'organisations', id: source.organisation.id, depth: 0, ...system })) as Doc
      expect(kept).toMatchObject({ mergedInto: target.organisation.id, pageEnabled: false, possibleDuplicate: false })
      expect(((await payload.findByID({ collection: 'organisations', id: target.organisation.id, depth: 0, ...system })) as Doc).possibleDuplicate).toBe(false)

      const audit = (
        await payload.find({ collection: 'audit-log' as never, where: { action: { equals: 'organisation.merge' } }, ...system })
      ).docs.find((row) => (row as Doc).targetID === String(target.organisation.id)) as Doc
      expect(audit).toMatchObject({ actorID: '1', tenantID: String(tenantA.id) })
      expect(audit.detail).toMatchObject({ jobs: 2, orders: 1, source: source.organisation.id, via: 'staff' })
    })

    it('hands the owner role to the survivor’s first member if it has no owner @S-064', async () => {
      const target = await makeOrg(tenantA.id, newName('Empty'))
      const source = await ownerOf(tenantA)

      await mergeOrganisations({ actorID: 1, payload, sourceID: source.organisation.id, targetID: target.id })

      expect(await userByEmail(source.email)).toMatchObject({ organisation: target.id, organisationRole: 'owner' })
    })

    it('does all of it or none of it @S-064', async () => {
      const target = await ownerOf(tenantA)
      const source = await ownerOf(tenantA)
      const job = await createJob(source.organisation.id, 'Kept')

      // A negative credit balance cannot happen, so make the credits step fail by pointing the
      // ledger at a row that refuses: an unknown actor id is fine, an unknown target is not.
      await expect(
        mergeOrganisations({ actorID: 1, payload, sourceID: source.organisation.id, targetID: 999_999 }),
      ).rejects.toMatchObject({ code: 'not_found' })

      expect(await organisationOf('jobs', job.id)).toBe(source.organisation.id)
      expect(await userByEmail(source.email)).toMatchObject({ organisation: source.organisation.id })
      expect(((await payload.findByID({ collection: 'organisations', id: source.organisation.id, depth: 0, ...system })) as Doc).mergedInto ?? null).toBeNull()
      void target
    })

    it('refuses to merge an organisation into itself, across tenants, or twice @S-064', async () => {
      const first = await makeOrg(tenantA.id, newName('A'))
      const second = await makeOrg(tenantA.id, newName('B'))
      const foreign = await makeOrg(tenantB.id, newName('C'))

      await expect(mergeOrganisations({ actorID: 1, payload, sourceID: first.id, targetID: first.id })).rejects.toMatchObject({ code: 'same_organisation' })
      await expect(mergeOrganisations({ actorID: 1, payload, sourceID: first.id, targetID: foreign.id })).rejects.toMatchObject({ code: 'different_tenants' })

      await mergeOrganisations({ actorID: 1, payload, sourceID: first.id, targetID: second.id })
      await expect(mergeOrganisations({ actorID: 1, payload, sourceID: first.id, targetID: second.id })).rejects.toMatchObject({ code: 'already_merged' })
      await expect(mergeOrganisations({ actorID: 1, payload, sourceID: second.id, targetID: first.id })).rejects.toMatchObject({ code: 'already_merged' })
    })

    it('is a site manager’s action: the endpoint checks the role, the tenant and the header @S-064', async () => {
      const first = await makeOrg(tenantA.id, newName('A'))
      const second = await makeOrg(tenantA.id, newName('B'))
      const third = await makeOrg(tenantA.id, newName('C'))

      const adminA = await payload.create({
        collection: 'users',
        data: { email: newEmail('admin'), password: 'correct horse battery', role: 'user', tenants: [{ role: 'tenant-admin', tenant: tenantA.id }] } as never,
        ...system,
      })
      const adminB = await payload.create({
        collection: 'users',
        data: { email: newEmail('admin'), password: 'correct horse battery', role: 'user', tenants: [{ role: 'tenant-admin', tenant: tenantB.id }] } as never,
        ...system,
      })
      const owner = await ownerOf(tenantA)

      const tokenFor = async (email: string) =>
        (await payload.login({ collection: 'users', data: { email, password: 'correct horse battery' }, overrideAccess: true })).token as string
      const ownerToken = owner.token

      const merge = async (id: number, token: null | string, body: unknown, confirm = true) => {
        const headers = new Headers({ 'content-type': 'application/json' })
        if (token) headers.set('authorization', `Bearer ${token}`)
        if (confirm) headers.set(MERGE_CSRF_HEADER, 'confirm')
        const response = await handleEndpoints({
          config,
          payloadInstanceCacheKey: INSTANCE_KEY,
          request: new Request(`http://localhost/api/organisations/${id}/merge`, { body: JSON.stringify(body), headers, method: 'POST' }),
        })
        return { body: (await response.json().catch(() => ({}))) as Record<string, any>, status: response.status }
      }

      const adminAToken = await tokenFor((adminA as Doc).email)
      expect((await merge(first.id, null, { targetId: second.id })).status).toBe(401)
      expect((await merge(first.id, await tokenFor((adminB as Doc).email), { targetId: second.id })).status).toBe(403)
      expect((await merge(first.id, ownerToken, { targetId: second.id })).status).toBe(403)
      expect((await merge(first.id, adminAToken, { targetId: second.id }, false)).status).toBe(403)
      expect((await merge(first.id, adminAToken, {})).status).toBe(400)

      const done = await merge(first.id, adminAToken, { targetId: second.id })
      expect(done.status).toBe(200)
      expect(done.body).toMatchObject({ source: first.id, target: second.id })

      const again = await merge(first.id, adminAToken, { targetId: third.id })
      expect(again.status).toBe(409)
      expect(again.body.error.code).toBe('already_merged')
    })
  })
})
