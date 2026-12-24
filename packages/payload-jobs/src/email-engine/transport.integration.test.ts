import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bootTestPayload, type TestHarness } from '../test'
import { decryptSecrets, loadTenantTransport, tenantEmailTransportFields } from './transport'

/**
 * Per-tenant email transport against a real Postgres (PJ-131): credentials are write-only,
 * stored encrypted, bound to their tenant, and decrypted only by the server-side loader.
 */

const databaseUrl = process.env.TEST_DATABASE_URL
const PASSWORD = 'correct-horse-battery-staple'
const CLIENT_SECRET = 'oauth-client-secret-value'
const REFRESH = 'oauth-refresh-token-value'

describe.skipIf(!databaseUrl)('tenant email transport @S-115', () => {
  let harness: TestHarness
  let payload: Payload
  const tenantA = () => harness.tenantA.id
  const tenantB = () => harness.tenantB.id

  const update = (id: number, emailTransport: Record<string, unknown>) =>
    payload.update({
      collection: 'tenants',
      data: { emailTransport } as never,
      id,
      overrideAccess: false,
      user: { ...harness.superAdmin, collection: 'users' } as never,
    })
  const raw = async (id: number) =>
    (await payload.findByID({ collection: 'tenants', depth: 0, id, overrideAccess: true })) as unknown as {
      emailTransport?: { provider?: string; smtp?: Record<string, unknown> }
    }

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: [],
      tenantData: (which) => ({ emailFromAddress: `hello-${which.toLowerCase()}@example.test` }),
      tenantFields: [{ name: 'emailFromAddress', type: 'email' }, ...tenantEmailTransportFields()],
    })
    payload = harness.payload
  })

  afterAll(async () => {
    if (harness) await harness.destroy()
  })

  it('sends through Cloudflare unless the tenant chose SMTP @S-115', async () => {
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-a@example.test' })).toEqual({ provider: 'cloudflare' })
    expect(await loadTenantTransport(payload, { fromAddress: 'someone@nowhere.test' })).toEqual({ provider: 'cloudflare' })
  })

  it('stores SMTP credentials encrypted and never returns them @S-115', async () => {
    const saved = await update(tenantA(), {
      provider: 'smtp',
      smtp: { auth: 'password', host: 'smtp.example.test', password: PASSWORD, port: 587, secure: 'starttls', username: 'jobs@example.test' },
    })
    const body = JSON.stringify(saved)
    expect(body).not.toContain(PASSWORD)
    expect(body).not.toContain('encrypted')
    expect((saved as unknown as { emailTransport: { smtp: { credentialsSaved: boolean } } }).emailTransport.smtp.credentialsSaved).toBe(true)

    const read = await payload.findByID({
      collection: 'tenants',
      depth: 0,
      id: tenantA(),
      overrideAccess: false,
      user: { ...harness.superAdmin, collection: 'users' } as never,
    })
    expect(JSON.stringify(read)).not.toContain(PASSWORD)
    expect(JSON.stringify(read)).not.toContain('"encrypted"')

    const stored = (await raw(tenantA())).emailTransport?.smtp?.encrypted as string
    expect(stored).toMatch(/^v1\./)
    expect(stored).not.toContain(PASSWORD)
    // Nothing in the table holds the password in the clear.
    const { rows } = await (payload.db as unknown as { pool: { query: (sql: string) => Promise<{ rows: unknown[] }> } }).pool.query(
      `select * from "${(payload.db as unknown as { schemaName?: string }).schemaName ?? 'public'}"."tenants"`,
    )
    expect(JSON.stringify(rows)).not.toContain(PASSWORD)
  })

  it('resolves the tenant by sender address and decrypts only in the loader @S-115', async () => {
    const transport = await loadTenantTransport(payload, { fromAddress: 'Hello-A@Example.test' })
    expect(transport).toMatchObject({
      provider: 'smtp',
      smtp: { auth: 'password', host: 'smtp.example.test', password: PASSWORD, port: 587, secure: 'starttls', username: 'jobs@example.test' },
    })
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-b@example.test' })).toEqual({ provider: 'cloudflare' })
  })

  it('keeps saved values when the inputs are left blank, and ignores a client-set ciphertext @S-115', async () => {
    const before = (await raw(tenantA())).emailTransport?.smtp?.encrypted
    await update(tenantA(), { provider: 'smtp', smtp: { host: 'smtp2.example.test', encrypted: 'v1.attacker.value', password: '' } })
    const after = await raw(tenantA())
    expect(after.emailTransport?.smtp?.encrypted).toBe(before)
    expect(after.emailTransport?.smtp?.host).toBe('smtp2.example.test')
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-a@example.test' })).toMatchObject({ smtp: { password: PASSWORD } })
  })

  it('switches to Google OAuth2 and merges each value as it is entered @S-115', async () => {
    await update(tenantA(), { provider: 'smtp', smtp: { auth: 'xoauth2', oauthClientId: 'client-id' } })
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-a@example.test' })).toMatchObject({
      provider: 'smtp',
      reason: 'SMTP OAuth2 credentials are incomplete',
    })
    await update(tenantA(), { smtp: { oauthClientSecret: CLIENT_SECRET } })
    await update(tenantA(), { smtp: { oauthRefreshToken: REFRESH } })
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-a@example.test' })).toMatchObject({
      smtp: { auth: 'xoauth2', oauth: { clientId: 'client-id', clientSecret: CLIENT_SECRET, refreshToken: REFRESH } },
    })
  })

  it('cannot read a ciphertext copied onto another tenant @S-115', async () => {
    const blob = (await raw(tenantA())).emailTransport?.smtp?.encrypted as string
    await expect(decryptSecrets(blob, payload.secret, tenantA())).resolves.toMatchObject({ oauthClientId: 'client-id' })
    await expect(decryptSecrets(blob, payload.secret, tenantB())).rejects.toThrow('Could not decrypt credentials')
    await expect(decryptSecrets(blob, 'another-secret', tenantA())).rejects.toThrow('Could not decrypt credentials')
  })

  it('removes saved credentials on request, and fails visibly instead of falling back @S-115', async () => {
    await update(tenantA(), { smtp: { clearCredentials: true } })
    const after = await raw(tenantA())
    expect(after.emailTransport?.smtp?.encrypted ?? null).toBeNull()
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-a@example.test' })).toEqual({
      provider: 'smtp',
      reason: 'SMTP credentials are not set',
    })
  })

  it('refuses credentials on a tenant that does not exist yet @S-115', async () => {
    await expect(
      payload.create({
        collection: 'tenants',
        data: { name: 'New', slug: 'new-one', emailTransport: { provider: 'smtp', smtp: { password: PASSWORD } } } as never,
        overrideAccess: true,
      }),
    ).rejects.toThrow('Save the tenant first')
  })
})
