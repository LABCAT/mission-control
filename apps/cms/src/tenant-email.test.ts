import type { PayloadEmailAdapter } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { senderAddress, tenantEmail, toSmtpConfig } from './tenant-email'

const smtpTransport = {
  provider: 'smtp' as const,
  smtp: {
    auth: 'xoauth2' as const,
    host: 'smtp.gmail.com',
    oauth: { clientId: 'cid', clientSecret: 'csecret', refreshToken: 'rtoken' },
    port: 587,
    secure: 'starttls' as const,
    username: 'jobs@vwok.test',
  },
}

const setup = (load: (...args: never[]) => unknown, extra: Record<string, unknown> = {}) => {
  const cloudflare = vi.fn(async () => ({ messageId: 'cf-id' }))
  const logger = { info: vi.fn() }
  const adapter = tenantEmail({
    cloudflare: (() => ({ defaultFromAddress: '', defaultFromName: '', name: 'cf', sendEmail: cloudflare })) as unknown as PayloadEmailAdapter,
    load: load as never,
    ...extra,
  })({ payload: { logger } as never })

  return { adapter, cloudflare, logger }
}

const message = { from: { address: 'jobs@vwok.test', name: 'Vanuatu Wok' }, html: '<p>Hi</p>', subject: 'Hello', to: 'person@example.test' }

describe('tenant email routing @S-115', () => {
  it('sends through Cloudflare for a tenant that did not choose SMTP @S-115', async () => {
    const send = vi.fn()
    const { adapter, cloudflare } = setup(async () => ({ provider: 'cloudflare' }), { send })

    await expect(adapter.sendEmail(message)).resolves.toEqual({ messageId: 'cf-id' })
    expect(cloudflare).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
  })

  it('sends through the tenant SMTP with Google OAuth2 and the tenant sender @S-115', async () => {
    const send = vi.fn(async () => '<smtp-id@vwok.test>')
    const { adapter, cloudflare } = setup(async () => smtpTransport, { send })

    await expect(adapter.sendEmail(message)).resolves.toEqual({ messageId: '<smtp-id@vwok.test>' })
    expect(cloudflare).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledWith(
      {
        auth: 'xoauth2',
        fromAddress: 'jobs@vwok.test',
        fromName: 'Vanuatu Wok',
        host: 'smtp.gmail.com',
        oauth: { clientId: 'cid', clientSecret: 'csecret', refreshToken: 'rtoken' },
        port: 587,
        secure: 'starttls',
        username: 'jobs@vwok.test',
      },
      message,
    )
  })

  it('redirects SMTP mail outside production, and delivers nothing without an inbox @S-115', async () => {
    const send = vi.fn(async () => '<id>')
    const redirected = setup(async () => smtpTransport, { redirect: () => ({ label: 'preview', to: 'qa@example.test' }), send })
    await redirected.adapter.sendEmail(message)
    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ subject: '[preview → person@example.test] Hello', to: 'qa@example.test' }),
    )

    const none = setup(async () => smtpTransport, { redirect: () => ({ label: 'preview' }), send: vi.fn() })
    await none.adapter.sendEmail(message)
    expect(none.logger.info).toHaveBeenCalled()
  })

  it('fails with a reason and never falls back when SMTP is not set up @S-115', async () => {
    const send = vi.fn()
    const { adapter, cloudflare } = setup(async () => ({ provider: 'smtp', reason: 'SMTP credentials are not set' }), { send })

    await expect(adapter.sendEmail(message)).rejects.toThrow('SMTP credentials are not set')
    expect(cloudflare).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('does not open sockets outside Workers @S-115', async () => {
    const { adapter, logger } = setup(async () => smtpTransport)
    await expect(adapter.sendEmail(message)).resolves.toBeUndefined()
    expect(logger.info).toHaveBeenCalledOnce()
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain('person@example.test')
  })

  it('finds the transport by the sending tenant on the message, and strips it @S-115', async () => {
    const load = vi.fn(async () => smtpTransport)
    const send = vi.fn(async (..._args: unknown[]) => '<id>')
    const { adapter } = setup(load, { send })

    await adapter.sendEmail({ ...message, tenant: 7 })
    expect(load).toHaveBeenCalledWith(expect.anything(), { fromAddress: 'jobs@vwok.test', tenantID: 7 })
    expect(JSON.stringify(send.mock.calls[0]?.[1])).not.toContain('"tenant"')
  })

  it('sends SMTP tenants to the e2e capture instead of opening a connection @S-115', async () => {
    const send = vi.fn()
    const { adapter, cloudflare } = setup(async () => smtpTransport, { capture: () => true, send })

    await expect(adapter.sendEmail(message)).resolves.toEqual({ messageId: 'cf-id' })
    expect(cloudflare).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
  })

  it('reads the sender from every address form @S-115', () => {
    expect(senderAddress('jobs@vwok.test')).toBe('jobs@vwok.test')
    expect(senderAddress('Vanuatu Wok <jobs@vwok.test>')).toBe('jobs@vwok.test')
    expect(senderAddress({ address: 'jobs@vwok.test' })).toBe('jobs@vwok.test')
    expect(senderAddress(undefined)).toBe('')
    expect(toSmtpConfig({ provider: 'smtp', smtp: { ...smtpTransport.smtp, auth: 'password', password: 'pw' } } as never, { address: 'a@b.test' })).toMatchObject({
      auth: 'password',
      password: 'pw',
    })
  })
})
