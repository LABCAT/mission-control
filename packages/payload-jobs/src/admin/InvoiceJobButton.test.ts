import { describe, expect, it } from 'vitest'

import { canRaiseOrderFor } from '../admin-posting'
import { canShowInvoice } from './InvoiceJobButton'

describe('Invoice organisation button visibility @S-046', () => {
  const draft = { organisation: 7, status: 'draft', tenant: 3 }
  const siteManager = { role: 'user', tenants: [{ role: 'tenant-admin', tenant: 3 }] }

  it('shows for a super admin or the tenant’s site manager on a draft or pending job with no order', () => {
    expect(canShowInvoice({ role: 'super-admin' }, draft)).toBe(true)
    expect(canShowInvoice(siteManager, draft)).toBe(true)
    expect(canShowInvoice({ role: 'user', tenants: [{ role: 'tenant-admin', tenant: { id: 3 } }] }, { ...draft, status: 'pending' })).toBe(true)
  })

  it('hides once the job is ordered or live, and without an organisation', () => {
    expect(canShowInvoice(siteManager, { ...draft, order: 9 })).toBe(false)
    expect(canShowInvoice(siteManager, { ...draft, order: { id: 9 } })).toBe(false)
    expect(canShowInvoice(siteManager, { ...draft, organisation: null })).toBe(false)
    for (const status of ['waiting_for_purchase', 'published', 'expired', 'cancelled']) {
      expect(canShowInvoice(siteManager, { ...draft, status })).toBe(false)
    }
  })

  it('hides for editors, employers, another tenant’s manager and signed-out visitors', () => {
    for (const role of ['editor', 'employer', 'seeker']) {
      expect(canShowInvoice({ role: 'user', tenants: [{ role, tenant: 3 }] }, draft)).toBe(false)
    }
    expect(canShowInvoice({ role: 'user', tenants: [{ role: 'tenant-admin', tenant: 4 }] }, draft)).toBe(false)
    expect(canShowInvoice(null, draft)).toBe(false)
  })

  it('agrees with the server rule', () => {
    expect(canRaiseOrderFor({ role: 'super-admin' } as never, 3, true)).toBe(true)
    expect(canRaiseOrderFor(siteManager as never, 3, true)).toBe(true)
    expect(canRaiseOrderFor(siteManager as never, 4, true)).toBe(false)
    expect(canRaiseOrderFor({ role: 'user', tenants: [{ role: 'editor', tenant: 3 }] } as never, 3, true)).toBe(false)
    expect(canRaiseOrderFor(null, 3, true)).toBe(false)
  })
})
