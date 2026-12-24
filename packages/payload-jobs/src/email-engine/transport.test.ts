import { describe, expect, it } from 'vitest'

import { decryptSecrets, encryptSecrets, resolveTenantTransport } from './transport'

const SECRET = 'a-payload-secret-for-tests'

const tenant = async (smtp: Record<string, unknown>, secrets: Record<string, string>) => ({
  emailTransport: { provider: 'smtp' as const, smtp: { ...smtp, encrypted: await encryptSecrets(secrets, SECRET, 1) } },
  id: 1,
})

describe('tenant email transport @S-115', () => {
  it('never lets a password login use STARTTLS @S-115', async () => {
    const starttls = await tenant({ auth: 'password', host: 'h.test', port: 587, secure: 'starttls', username: 'u' }, { password: 'pw' })
    expect(await resolveTenantTransport(starttls, SECRET)).toEqual({
      provider: 'smtp',
      reason: 'SMTP password login needs implicit TLS (port 465)',
    })

    const tls = await tenant({ auth: 'password', host: 'h.test', port: 465, secure: 'tls', username: 'u' }, { password: 'pw' })
    expect(await resolveTenantTransport(tls, SECRET)).toMatchObject({ smtp: { password: 'pw', secure: 'tls' } })
  })

  it('allows Google OAuth2 over STARTTLS @S-115', async () => {
    const oauth = await tenant(
      { auth: 'xoauth2', host: 'smtp.gmail.com', port: 587, secure: 'starttls', username: 'u@x.test' },
      { oauthClientId: 'a', oauthClientSecret: 'b', oauthRefreshToken: 'c' },
    )
    expect(await resolveTenantTransport(oauth, SECRET)).toMatchObject({ smtp: { auth: 'xoauth2', secure: 'starttls' } })
  })

  it('treats a tenant on Cloudflare as Cloudflare, and a tampered blob as unreadable @S-115', async () => {
    expect(await resolveTenantTransport({ emailTransport: { provider: 'cloudflare' }, id: 1 }, SECRET)).toEqual({ provider: 'cloudflare' })
    const good = await encryptSecrets({ password: 'pw' }, SECRET, 1)
    const bad = { emailTransport: { provider: 'smtp' as const, smtp: { encrypted: `${good.slice(0, -2)}AA`, host: 'h.test', username: 'u' } }, id: 1 }
    expect(await resolveTenantTransport(bad, SECRET)).toMatchObject({ reason: 'SMTP credentials cannot be read; enter them again' })
    await expect(decryptSecrets(good, SECRET, 2)).rejects.toThrow('Could not decrypt credentials')
  })
})
