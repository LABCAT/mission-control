import { payloadJobs, withGlobalViewRedirectFix } from '@mission-control/payload-jobs'
import { payloadJobsAlerts } from '@mission-control/payload-jobs-alerts'
import { payloadJobsXero } from '@mission-control/payload-jobs-xero'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { formBuilderPlugin } from '@payloadcms/plugin-form-builder'
import { multiTenantPlugin } from '@payloadcms/plugin-multi-tenant'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { buildConfig, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { Documents } from './collections/Documents'
import { Folders } from './collections/Folders'
import { Media } from './collections/Media'
import { SiteKeys } from './collections/SiteKeys'
import { Tags } from './collections/Tags'
import { Tenants } from './collections/Tenants'
import { Users } from './collections/Users'
import { formBuilderOptions } from './forms'
import { multiTenantOptions } from './tenancy'

const databaseUrl = process.env.TEST_DATABASE_URL

// The plugin's `rsc` entry also loads its tenant selector and a stylesheet, which Node cannot
// import. The redirect component itself is the plugin's own, unchanged.
vi.mock('@payloadcms/plugin-multi-tenant/rsc', async () => {
  const { createRequire } = await import('node:module')
  const dist = createRequire(import.meta.url).resolve('@payloadcms/plugin-multi-tenant').replace(/index\.js$/, '')

  return await import(/* @vite-ignore */ `${dist}components/GlobalViewRedirect/index.js`)
})

type Action = { path: string; serverProps?: Record<string, unknown> }
type ServerStub = { redirected: string[] }

/**
 * The site settings of a site are one document per tenant, so Payload's admin sends the site
 * manager from the list (and from any other id) to their own document (PJ-136). The plugin
 * compares the id in the URL, always a string, with the id of the document, a number on
 * Postgres, so it must be told which kind of id the database uses.
 */
describe.skipIf(!databaseUrl)('site settings in the site manager admin @S-399', () => {
  let payload: Payload
  const tenants: Record<'A' | 'B', number> = { A: 0, B: 0 }
  const settings: Record<'A' | 'B', number> = { A: 0, B: 0 }
  const users: Record<string, unknown> = {}

  beforeAll(async () => {
    const config = await buildConfig({
      admin: { user: 'users' },
      auth: { passwordHashIterations: 100000 },
      collections: [Users, Media, Folders, Tags, Tenants, SiteKeys, Documents],
      editor: lexicalEditor(),
      db: postgresAdapter({
        pool: { connectionString: databaseUrl, max: 5 },
        push: true,
        schemaName: 'site_settings_admin_test',
      }),
      // Same order as payload.config.ts, so the test sees the config the CMS ships.
      plugins: [
        payloadJobs({ tenancy: 'multi' }),
        payloadJobsAlerts(),
        payloadJobsXero(),
        formBuilderPlugin(formBuilderOptions()),
        multiTenantPlugin(multiTenantOptions),
        withGlobalViewRedirectFix,
      ],
      secret: 'test-secret',
    })
    payload = await getPayload({ config, key: 'site-settings-admin-test' })

    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    // The first user of an empty database becomes a super admin; keep that one out of the cases.
    const first = await payload.create({
      collection: 'users',
      data: { email: `first-${run}@example.invalid`, password: 'test-password', role: 'user' } as never,
      overrideAccess: true,
    })
    users.first = first
    for (const which of ['A', 'B'] as const) {
      const tenant = await payload.create({
        collection: 'tenants',
        data: {
          adminEmail: `admin@${which}.example.invalid`,
          currency: 'VUV',
          currencyMinorUnits: 0,
          defaultLocale: 'en',
          emailFromAddress: `noreply@${which}.example.invalid`,
          emailFromName: which,
          locales: [{ locale: 'en' }],
          name: which,
          slug: `${which.toLowerCase()}-${run}`,
          taxLabel: 'VAT',
          timezone: 'Pacific/Efate',
        } as never,
        overrideAccess: true,
      })
      tenants[which] = tenant.id as number

      // The tenant create seeds the site's settings (PJ-67).
      const found = await payload.find({
        collection: 'site-settings',
        overrideAccess: true,
        where: { tenant: { equals: tenants[which] } },
      })
      settings[which] = found.docs[0]!.id as number

      for (const role of ['tenant-admin', 'editor']) {
        const email = `${role}-${which}-${run}@example.invalid`
        await payload.create({
          collection: 'users',
          data: { email, password: 'test-password', role: 'user', tenants: [{ role, tenant: tenants[which] }] } as never,
          overrideAccess: true,
        })
        // A user as the admin sees it: signed in, not as the create call returned it.
        const { token } = await payload.login({ collection: 'users', data: { email, password: 'test-password' } })
        const signedIn = (await payload.auth({ headers: new Headers({ authorization: `JWT ${token}` }) })).user
        expect((signedIn as { role?: string }).role, `${email} must not be a super admin`).toBe('user')
        users[`${role}-${which}`] = signedIn
      }
    }
  }, 120_000)

  afterAll(async () => {
    if (payload) {
      await payload.delete({
        collection: 'users',
        context: { payloadJobsPurge: true },
        overrideAccess: true,
        where: { id: { in: Object.values(users).map((user) => (user as { id: number }).id) } },
      })
      await payload.delete({
        collection: 'tenants',
        overrideAccess: true,
        where: { id: { in: [tenants.A, tenants.B] } },
      })
      await payload.destroy()
    }
  })

  /** The action Payload renders on every admin view, as the config ships it. */
  const redirectAction = (): Action => {
    const actions = (payload.config.admin.components?.actions ?? []) as unknown as Action[]
    const found = actions.find(
      (action) => typeof action === 'object' && Array.isArray(action.serverProps?.globalSlugs),
    )
    if (!found) throw new Error('the config has no multi-tenant global view redirect')
    return found
  }

  /** Run the configured redirect component the way the admin does; return where it sent the user. */
  const visit = async (
    user: unknown,
    viewType: 'document' | 'list',
    docID?: string,
    tenant: number = (user as { tenants: { tenant: number }[] }).tenants[0]!.tenant,
  ): Promise<string[]> => {
    const action = redirectAction()
    const [moduleName, exportName] = action.path.split('#') as [string, string]
    const component = (await import(/* @vite-ignore */ resolveAction(moduleName)))[exportName] as (
      args: Record<string, unknown>,
    ) => Promise<void>
    const stub: ServerStub = { redirected: [] }

    await component({
      ...action.serverProps,
      collectionSlug: 'site-settings',
      docID,
      payload,
      server: {
        getHeaders: async () => new Headers({ cookie: `payload-tenant=${tenant}` }),
        redirect: (url: string) => stub.redirected.push(url),
        unauthorized: () => stub.redirected.push('unauthorized'),
      },
      user,
      viewType,
    })

    return stub.redirected
  }

  const resolveAction = (moduleName: string): string =>
    moduleName === '@mission-control/payload-jobs/rsc'
      ? '../../../packages/payload-jobs/src/admin/GlobalViewRedirect.ts'
      : '@payloadcms/plugin-multi-tenant/rsc'

  it('opens the settings document from the list', async () => {
    for (const role of ['tenant-admin', 'editor']) {
      expect(await visit(users[`${role}-A`], 'list')).toEqual([`/admin/collections/site-settings/${settings.A}`])
    }
  })

  it('stays on the tenant’s own settings document, with the id as it appears in the URL', async () => {
    for (const role of ['tenant-admin', 'editor']) {
      expect(await visit(users[`${role}-A`], 'document', String(settings.A))).toEqual([])
    }
  })

  it('sends a site manager who asks for another site’s settings to their own, never to the other site’s', async () => {
    expect(await visit(users['tenant-admin-A'], 'document', String(settings.B))).toEqual([
      `/admin/collections/site-settings/${settings.A}`,
    ])
    expect(await visit(users['tenant-admin-B'], 'document', String(settings.A))).toEqual([
      `/admin/collections/site-settings/${settings.B}`,
    ])
  })

  it('does not let a site manager pick a tenant they are not a member of', async () => {
    // A forged payload-tenant cookie falls back to the user's own first tenant.
    expect(await visit(users['tenant-admin-A'], 'document', String(settings.A), tenants.B)).toEqual([])
    expect(await visit(users['tenant-admin-A'], 'list', undefined, tenants.B)).toEqual([
      `/admin/collections/site-settings/${settings.A}`,
    ])
  })

  it('is the only collection the site manager menu sends through a redirect', () => {
    expect(redirectAction().serverProps?.globalSlugs).toEqual(['site-settings'])
  })
})
