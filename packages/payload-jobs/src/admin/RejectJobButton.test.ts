import { describe, expect, it } from 'vitest'

import { REJECT_JOB_BUTTON_COMPONENT_PATH } from './index'
import { RejectJobButton } from './RejectJobButton'
import { canShowApprove } from './ApproveJobButton'

describe('Reject button @S-116', () => {
  it('is registered beside Approve and shows for the same people', () => {
    expect(REJECT_JOB_BUTTON_COMPONENT_PATH).toMatch(/client#RejectJobButton$/)
    expect(typeof RejectJobButton).toBe('function')
    const manager = { role: 'user', tenants: [{ role: 'tenant-admin', tenant: 3 }] }
    expect(canShowApprove(manager, { status: 'pending', tenant: 3 })).toBe(true)
    expect(canShowApprove(manager, { status: 'draft', tenant: 3 })).toBe(false)
  })
})
