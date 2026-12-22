import { describe, expect, it } from 'vitest'

import { emailCapture } from './email-redirect'

describe('e2e mail capture (PJ-71)', () => {
  it('is off without a capture URL', () => {
    expect(emailCapture({})).toEqual({})
  })

  it('sends through the capture URL outside production', () => {
    expect(emailCapture({ E2E_MAIL_CAPTURE_URL: 'http://127.0.0.1:8925/emails', ENVIRONMENT: 'e2e' })).toEqual({
      provider: 'resend',
      resend: { apiKey: 'e2e-capture', endpoint: 'http://127.0.0.1:8925/emails' },
    })
  })

  it('is ignored in production, however it got set', () => {
    expect(emailCapture({ E2E_MAIL_CAPTURE_URL: 'http://127.0.0.1:8925/emails', ENVIRONMENT: 'Production' })).toEqual({})
  })
})
