import { describe, expect, it, vi } from 'vitest'

import { sendTestEmailEndpoint } from './tenant-test-email'

const tenant = { emailFromAddress: 'jobs@vwok.test', emailFromName: 'Vanuatu Wok', emailTransport: { provider: 'smtp' }, name: 'Vanuatu Wok' }

const call = async (user: unknown, sendEmail: (...args: never[]) => unknown, found: unknown = tenant) =>
  sendTestEmailEndpoint.handler({
    payload: { findByID: vi.fn(async () => found), sendEmail },
    routeParams: { id: '1' },
    user,
  } as never)

const superAdmin = { email: 'admin@example.test', role: 'super-admin' }

describe('tenant test email @S-115', () => {
  it('sends one test to the signed-in super admin from the tenant sender @S-115', async () => {
    const sendEmail = vi.fn(async () => undefined)
    const response = await call(superAdmin, sendEmail)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, transport: 'smtp' })
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ from: { address: 'jobs@vwok.test', name: 'Vanuatu Wok' }, to: 'admin@example.test' }),
    )
  })

  it('refuses anyone who is not a super admin @S-115', async () => {
    const sendEmail = vi.fn()
    expect((await call({ email: 'x@example.test', role: 'user' }, sendEmail)).status).toBe(403)
    expect((await call(null, sendEmail)).status).toBe(403)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('reports a failure without addresses or credentials @S-115', async () => {
    const response = await call(superAdmin, vi.fn(async () => Promise.reject(new Error('550 rejected admin@example.test'))))

    expect(response.status).toBe(502)
    const body = (await response.json()) as { error: string; ok: boolean }
    expect(body.ok).toBe(false)
    expect(body.error).not.toContain('admin@example.test')
  })
})
