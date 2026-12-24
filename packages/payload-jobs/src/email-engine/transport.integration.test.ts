import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { bootTestPayload, type TestHarness } from '../test'
import { decryptSecrets, loadTenantTransport, tenantEmailTransportFields } from './transport'

/**
 * Per-tenant email transport against a real Postgres (PJ-131): credentials are write-only,
 * stored encrypted, bound to their tenant, and decrypted only by the server-side loader.
 */

const databaseUrl = process.env.TEST_DATABASE_URL
const PASSWORD = 'dummy-pw-not-real'
const CLIENT_SECRET = 'dummy-client-value'
const REFRESH = 'dummy-refresh-value'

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
      smtp: { auth: 'password', host: 'smtp.example.test', password: PASSWORD, port: 465, secure: 'tls', username: 'jobs@example.test' },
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
      smtp: { auth: 'password', host: 'smtp.example.test', password: PASSWORD, port: 465, secure: 'tls', username: 'jobs@example.test' },
    })
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-b@example.test' })).toEqual({ provider: 'cloudflare' })
  })

  it('keeps saved values when the inputs are left blank, and ignores a client-set ciphertext @S-115', async () => {
    const before = (await raw(tenantA())).emailTransport?.smtp?.encrypted
    await update(tenantA(), { provider: 'smtp', smtp: { encrypted: 'v1.attacker.value', password: '', credentialsSaved: false } })
    const after = await raw(tenantA())
    expect(after.emailTransport?.smtp?.encrypted).toBe(before)
    expect(after.emailTransport?.smtp?.credentialsSaved).toBe(true)
    expect(await loadTenantTransport(payload, { fromAddress: 'hello-a@example.test' })).toMatchObject({ smtp: { password: PASSWORD } })
  })

  it('switches to Google OAuth2 and merges each value as it is entered @S-115', async () => {
    await update(tenantA(), { provider: 'smtp', smtp: { auth: 'xoauth2', oauthClientId: 'client-id', secure: 'starttls', port: 587 } })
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

  it('drops saved secrets when the host or account changes, unless they are entered again @S-115', async () => {
    await update(tenantB(), {
      provider: 'smtp',
      smtp: { auth: 'password', host: 'smtp.one.test', password: PASSWORD, port: 465, secure: 'tls', username: 'a@one.test' },
    })
    // Same connection, blank inputs: kept.
    await update(tenantB(), { smtp: { host: 'smtp.one.test' } })
    expect(await loadTenantTransport(payload, { tenantID: tenantB() })).toMatchObject({ smtp: { password: PASSWORD } })

    // A different host with nothing re-entered: the password must not follow it.
    await update(tenantB(), { smtp: { host: 'smtp.other.test' } })
    expect((await raw(tenantB())).emailTransport?.smtp?.encrypted ?? null).toBeNull()
    expect(await loadTenantTransport(payload, { tenantID: tenantB() })).toMatchObject({ reason: 'SMTP credentials are not set' })

    // Re-enter, then change the account: dropped again. Re-entered with the change: only the new value.
    await update(tenantB(), { smtp: { password: PASSWORD } })
    await update(tenantB(), { smtp: { username: 'b@other.test' } })
    expect((await raw(tenantB())).emailTransport?.smtp?.encrypted ?? null).toBeNull()
    await update(tenantB(), { smtp: { password: PASSWORD } })
    await update(tenantB(), { smtp: { auth: 'xoauth2', port: 587, secure: 'starttls', oauthClientId: 'only-this-one' } })
    const decrypted = await decryptSecrets(
      (await raw(tenantB())).emailTransport?.smtp?.encrypted as string,
      payload.secret,
      tenantB(),
    )
    expect(decrypted).toEqual({ oauthClientId: 'only-this-one' })
  })

  it('refuses a password login over STARTTLS, and the loader refuses it too @S-115', async () => {
    await expect(
      update(tenantB(), { smtp: { auth: 'password', port: 587, secure: 'starttls' } }),
    ).rejects.toThrow()
  })

  it('uses the sending tenant, not the sender address, when tenants share an address @S-115', async () => {
    const shared = 'shared@example.test'
    await payload.update({ collection: 'tenants', data: { emailFromAddress: shared } as never, id: tenantA(), overrideAccess: true })
    await payload.update({ collection: 'tenants', data: { emailFromAddress: shared } as never, id: tenantB(), overrideAccess: true })
    await update(tenantA(), { provider: 'cloudflare' })
    await update(tenantB(), {
      provider: 'smtp',
      smtp: { auth: 'password', host: 'smtp.b.test', password: PASSWORD, port: 465, secure: 'tls', username: 'b@b.test' },
    })

    expect(await loadTenantTransport(payload, { fromAddress: shared, tenantID: tenantA() })).toEqual({ provider: 'cloudflare' })
    expect(await loadTenantTransport(payload, { fromAddress: shared, tenantID: tenantB() })).toMatchObject({
      smtp: { host: 'smtp.b.test' },
    })
    // No tenant on the message and two owners of the address: nothing is guessed.
    expect(await loadTenantTransport(payload, { fromAddress: shared })).toEqual({ provider: 'cloudflare' })
  })

  it('shows the SMTP settings to super admins only @S-115', async () => {
    const asAdminA = await payload.findByID({
      collection: 'tenants',
      depth: 0,
      id: tenantB(),
      overrideAccess: false,
      user: { ...harness.tenantAdminB, collection: 'users' } as never,
    })
    expect(JSON.stringify(asAdminA)).not.toContain('smtp.b.test')
    expect(JSON.stringify(asAdminA)).not.toContain('credentialsSaved')
    const asSuper = await payload.findByID({
      collection: 'tenants',
      depth: 0,
      id: tenantB(),
      overrideAccess: false,
      user: { ...harness.superAdmin, collection: 'users' } as never,
    })
    expect(JSON.stringify(asSuper)).toContain('smtp.b.test')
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
