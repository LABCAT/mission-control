import { describe, expect, it } from 'vitest'

import { emailCapture } from './email-redirect'

describe('e2e mail capture (PJ-71)', () => {
  it('is off without a capture URL', () => {
    expect(emailCapture({})).toEqual({})
  })

  it('sends through a loopback capture URL in the e2e environment', () => {
    expect(emailCapture({ E2E_MAIL_CAPTURE_URL: 'http://127.0.0.1:8925/emails', ENVIRONMENT: 'e2e' })).toEqual({
      provider: 'resend',
      resend: { apiKey: 'e2e-capture', endpoint: 'http://127.0.0.1:8925/emails' },
    })
    expect(emailCapture({ E2E_MAIL_CAPTURE_URL: 'http://localhost:8925/emails', ENVIRONMENT: 'E2E' })).toHaveProperty('provider', 'resend')
  })

  it('is ignored in production, preview, staging and when no environment is set', () => {
    for (const environment of ['production', 'Production', 'preview', 'staging', undefined]) {
      expect(emailCapture({ E2E_MAIL_CAPTURE_URL: 'http://127.0.0.1:8925/emails', ENVIRONMENT: environment })).toEqual({})
    }
  })

  it('refuses a capture URL that is not on this machine, even in the e2e environment', () => {
    for (const url of ['https://mail.example.com/emails', 'http://127.0.0.1.evil.example/emails', 'http://evil.example/@localhost', 'not a url', 'ftp://localhost/x']) {
      expect(emailCapture({ E2E_MAIL_CAPTURE_URL: url, ENVIRONMENT: 'e2e' }), url).toEqual({})
    }
  })
})
