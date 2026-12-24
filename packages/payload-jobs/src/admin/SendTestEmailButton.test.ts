import { describe, expect, it } from 'vitest'

import { htmlToText } from '../email-engine/send'
import { renderEmail } from '../email-engine/render'
import { createEmailEventRegistry } from '../email-engine/events'
import { testResultMessage } from './SendTestEmailButton'

describe('send a test to me @S-107', () => {
  it('says what happened in one sentence @S-107', () => {
    expect(testResultMessage({ status: 'sent' })).toBe('Test sent to your address.')
    expect(testResultMessage({ redirected: true, status: 'sent' })).toContain('test inbox')
    expect(testResultMessage({ status: 'skipped' })).toContain('Nothing was sent')
    expect(testResultMessage({ error: 'tenant has no sender address', status: 'failed' })).toBe(
      'The test could not be sent: tenant has no sender address',
    )
    expect(testResultMessage({})).toBe('The test could not be sent.')
  })

  it('shows each variable by its name, escaped, instead of reading the record @S-107', async () => {
    const event = createEmailEventRegistry().get('account-welcome')!
    const out = await renderEmail({ doc: { firstName: 'Real Name' }, event, sample: true })

    expect(out.html).toContain('[First name]')
    expect(out.html).not.toContain('Real Name')
    expect(out.subject).toBe('Welcome to [Site name]')
  })

  it('turns our own HTML into readable text @S-107', () => {
    expect(htmlToText('<style>p{}</style><p>One &amp; two</p><table><tr><td>A</td><td>B</td></tr></table><p>x<br>y</p>')).toBe(
      'One & two\nA  B\n\nx\ny',
    )
  })
})
