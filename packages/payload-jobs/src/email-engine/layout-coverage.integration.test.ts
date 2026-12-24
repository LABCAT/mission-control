import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { bootTestPayload, type TestHarness } from '../test'
import { payloadAuthEmails } from '../auth-emails'
import { formEmailSender, plainFormSubject } from '../forms'
import { ACCOUNT_EMAIL_EVENTS } from './account-events'
import { createEmailEventRegistry } from './events'
import { emailLogCollection } from './log'
import { renderEventEmail, sendTemplate, wrapInTenantLayout } from './send'
import { tenantEmailFields } from './settings'
import { emailTemplatesCollection, sendTestEmailEndpoint } from './templates'
import { defaultBodyState } from './events'

/**
 * Every email the platform sends is in the tenant's layout (S-107, PJ-142): the engine's own
 * events, the test send, Payload's admin reset, the form notification and the transport test.
 */

const databaseUrl = process.env.TEST_DATABASE_URL

const events = createEmailEventRegistry()

type Sent = { from: { address: string; name?: string }; html: string; subject: string; text?: string; to: string }

describe.skipIf(!databaseUrl)('every email uses the tenant layout @S-107', () => {
  let harness: TestHarness
  let payload: Payload
  let sent: Sent[]

  const footer = {
    root: {
      type: 'root',
      children: [{ type: 'paragraph', children: [{ type: 'text', format: 0, text: 'Alpha Jobs, Port Vila', version: 1 }], version: 1 }],
      version: 1,
    },
  }

  const expectAlphaLayout = (html: string) => {
    expect(html).toContain('#0a6e3f')
    expect(html).toContain('https://cdn.example.test/alpha.png')
    expect(html).toContain('Alpha Jobs, Port Vila')
  }

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: [emailTemplatesCollection({ events }), emailLogCollection()],
      tenantData: (which) => ({
        emailBranding:
          which === 'A'
            ? { brandColour: '#0a6e3f', footer, logoUrl: 'https://cdn.example.test/alpha.png' }
            : { brandColour: '#7a1f1f', logoUrl: 'https://cdn.example.test/bravo.png' },
        emailFromAddress: `hello-${which.toLowerCase()}@example.test`,
        emailFromName: `Site ${which}`,
        name: which === 'A' ? 'Alpha' : 'Bravo',
      }),
      tenantFields: [
        { name: 'emailFromAddress', type: 'email' },
        { name: 'emailFromName', type: 'text' },
        ...tenantEmailFields(),
      ],
    })
    payload = harness.payload
    ;(payload.config as { custom?: unknown }).custom = {
      payloadJobs: {
        email: { events, logSlug: 'email-log', settingsSlug: 'job-board-settings', templatesSlug: 'email-templates', tenancy: 'multi', tenantsSlug: 'tenants' },
      },
    }
  })

  afterAll(async () => {
    if (harness) await harness.destroy()
  })

  beforeEach(async () => {
    sent = []
    ;(payload as { sendEmail: unknown }).sendEmail = async (message: Sent) => {
      sent.push(message)
    }
    await payload.delete({ collection: 'email-log' as never, overrideAccess: true, where: { id: { exists: true } } })
    await payload.delete({ collection: 'email-templates' as never, overrideAccess: true, where: { id: { exists: true } } })
  })

  const template = (tenant: number, data: Record<string, unknown>) =>
    payload.create({ collection: 'email-templates' as never, data: { tenant, ...data } as never, overrideAccess: true })

  it('wraps ready-made HTML in the tenant’s logo, colour and footer, with a text part @S-107', async () => {
    const out = await wrapInTenantLayout(payload, harness.tenantA.id, '<p>Hello <b>there</b><br>second line</p>')

    expectAlphaLayout(out.html)
    expect(out.text).toContain('Hello there')
    expect(out.text).toContain('second line')
    expect(out.text).toContain('Alpha Jobs, Port Vila')
    // Another tenant's branding never leaks in.
    expect((await wrapInTenantLayout(payload, harness.tenantB.id, '<p>x</p>')).html).not.toContain('alpha.png')
    // No tenant (or one that is gone): the default layout, not an error.
    expect((await wrapInTenantLayout(payload, null, '<p>x</p>')).html).toContain('<p>x</p>')
    expect((await wrapInTenantLayout(payload, 999_999, '<p>x</p>')).html).toContain('<p>x</p>')
  })

  describe('form notifications', () => {
    const send = (data: { tenant?: unknown }, emails: Record<string, unknown>[]) =>
      formEmailSender({ tenantsSlug: 'tenants' })(emails as never, { data: data as never, req: { payload } as never })

    it('sends the form’s message inside the tenant layout, as the tenant, with one-line plain subject @S-107', async () => {
      const [email] = await send({ tenant: harness.tenantA.id }, [
        {
          from: '',
          // The form builder has already escaped the visitor's values in the body.
          html: '<div><p>Name: &lt;script&gt;alert(1)&lt;/script&gt;</p></div>',
          replyTo: 'visitor@example.com',
          subject: 'Message from O&#39;Brien &amp; Sons\r\nBcc: attacker@example.com',
          to: 'admin@example.test',
        },
      ])

      expectAlphaLayout(email!.html)
      expect(email!.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
      expect(email!.html).not.toContain('<script>')
      expect(email!.text).toContain('Name: <script>alert(1)</script>')
      expect(email).toMatchObject({ from: 'Site A <hello-a@example.test>', replyTo: 'visitor@example.com' })
      // Plain text, on one line: no `&#39;`, and no way to start a Bcc header.
      expect(email!.subject).toBe("Message from O'Brien & Sons Bcc: attacker@example.com")
      expect(email!.subject).not.toMatch(/[\r\n]/)
    })

    it('keeps the headers on one line and leaves empty ones out @S-107', async () => {
      const [email] = await send({ tenant: harness.tenantB.id }, [
        { bcc: '', cc: 'a@example.com\r\nBcc: x@example.com', from: '', html: '<p>x</p>', replyTo: null, subject: 's', to: 'a@example.com\nx@example.com' },
      ])

      expect(email!.html).toContain('bravo.png')
      expect(email!.html).not.toContain('alpha.png')
      expect(email!.cc).toBe('a@example.com Bcc: x@example.com')
      expect(email!.to).toBe('a@example.com x@example.com')
      expect('bcc' in email!).toBe(false)
      expect('replyTo' in email!).toBe(false)
    })

    it('turns the form builder’s HTML-escaped subject back into plain text @S-107', () => {
      expect(plainFormSubject('Tom &amp; Jerry &lt;3 &quot;hi&quot; &#39;x&#39;')).toBe('Tom & Jerry <3 "hi" \'x\'')
      expect(plainFormSubject('a\u2028b\r\n\r\nc')).toBe('a b c')
    })
  })

  describe('Payload’s own password reset and verification', () => {
    const user = (tenant?: number) => ({ email: 'staff@example.test', tenants: tenant ? [{ role: 'tenant-admin', tenant }] : [] })
    const req = () => ({ payload, url: 'http://cms.example.test/admin/forgot' }) as never

    it('renders the reset from the tenant’s template and layout, with the admin link @S-107', async () => {
      await template(harness.tenantA.id, {
        body: defaultBodyState([['Reset for ', { variable: 'siteName' }, ': ', { variable: 'resetLink' }]]),
        event: 'account-password-reset',
        subject: 'New password for {{siteName}}',
      })
      const { forgotPassword } = payloadAuthEmails('users')
      const args = { req: req(), token: 'abc123', user: user(harness.tenantA.id) } as never

      const html = (await forgotPassword.generateEmailHTML!(args)) as string
      expect(html).toContain('Reset for Alpha: http://cms.example.test/admin/reset/abc123')
      expectAlphaLayout(html)
      expect(await forgotPassword.generateEmailSubject!(args)).toBe('New password for Alpha')
    })

    it('uses the default text in the default layout for a user with no tenant, and for verification @S-107', async () => {
      const { forgotPassword, verify } = payloadAuthEmails('users')
      const noTenant = { req: req(), token: 'tok', user: user() } as never

      const html = (await forgotPassword.generateEmailHTML!(noTenant)) as string
      expect(html).toContain('http://cms.example.test/admin/reset/tok')
      expect(html).not.toContain('alpha.png')
      expect(await forgotPassword.generateEmailSubject!(noTenant)).toMatch(/^Reset your .* password$/)

      const verifyHtml = (await verify.generateEmailHTML!({ req: req(), token: 'v1', user: user(harness.tenantB.id) } as never)) as string
      expect(verifyHtml).toContain('http://cms.example.test/admin/users/verify/v1')
      expect(verifyHtml).toContain('bravo.png')
    })

    it('keeps Payload’s wording, with the link escaped, where the email engine is off @S-107', async () => {
      const custom = payload.config.custom
      ;(payload.config as { custom?: unknown }).custom = {}
      try {
        const html = (await payloadAuthEmails('users').forgotPassword.generateEmailHTML!({ req: req(), token: 'a"b', user: user() } as never)) as string
        expect(html).toContain('/admin/reset/a&quot;b')
        expect(html).not.toContain('a"b')
      } finally {
        ;(payload.config as { custom?: unknown }).custom = custom
      }
    })
  })

  describe('send a test', () => {
    const call = (user: unknown, id: number | string) =>
      sendTestEmailEndpoint().handler({ payload, routeParams: { id }, user } as never)

    it('sends the saved template to the signed-in user, with each variable shown by name and a [Test] subject @S-107', async () => {
      const row = (await template(harness.tenantA.id, {
        body: defaultBodyState([['Verify: ', { variable: 'verifyLink' }]]),
        enabled: true,
        event: 'account-verify-email',
        subject: 'Confirm {{siteName}}',
      })) as { id: number }

      const response = await call({ ...harness.tenantAdminA, email: 'manager@example.test' }, row.id)

      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ ok: true, status: 'sent' })
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({ from: { address: 'hello-a@example.test' }, subject: '[Test] Confirm [Site name]', to: 'manager@example.test' })
      expect(sent[0]!.html).toContain('Verify: [Verify link]')
      expectAlphaLayout(sent[0]!.html)
      expect(sent[0]!.text).toContain('Verify: [Verify link]')
    })

    it('does not send to anyone else, to another site’s manager, or a seeker @S-107', async () => {
      const row = (await template(harness.tenantA.id, { event: 'account-welcome' })) as { id: number }

      expect((await call(harness.tenantAdminB, row.id)).status).toBe(404)
      expect((await call(null, row.id)).status).toBe(404)
      expect((await call({ email: 's@example.test', role: 'user', tenants: [{ role: 'seeker', tenant: harness.tenantA.id }] }, row.id)).status).toBe(403)
      expect((await call(harness.tenantAdminA, 999_999)).status).toBe(404)
      expect(sent).toHaveLength(0)
    })

    it('also tests a template the site has switched off @S-107', async () => {
      const row = (await template(harness.tenantA.id, { enabled: false, event: 'account-welcome' })) as { id: number }

      expect((await call(harness.tenantAdminA, row.id)).status).toBe(200)
      expect(sent).toHaveLength(1)
    })
  })

  it('has a template for every account email, and the sign-in code cannot be switched off @S-107', () => {
    expect(ACCOUNT_EMAIL_EVENTS.map((event) => event.slug)).toEqual(expect.arrayContaining(['account-sign-in-code', 'account-verify-email', 'account-password-reset']))
    expect(events.get('account-sign-in-code')?.mustSend).toBe(true)
  })

  it('renders an event from the tenant template for a sender that is not sendTemplate, and not at all when the engine is off @S-107', async () => {
    await template(harness.tenantA.id, { body: defaultBodyState([['Hi ', { variable: 'siteName' }]]), event: 'account-welcome', subject: 'W {{siteName}}' })

    const out = await renderEventEmail(payload, 'account-welcome', { siteName: 'Alpha <i>x</i>' }, { tenant: harness.tenantA.id })
    expect(out!.subject).toBe('W Alpha <i>x</i>')
    expect(out!.html).toContain('Hi Alpha &lt;i&gt;x&lt;/i&gt;')

    const custom = payload.config.custom
    ;(payload.config as { custom?: unknown }).custom = {}
    try {
      expect(await renderEventEmail(payload, 'account-welcome', {}, { tenant: harness.tenantA.id })).toBeNull()
    } finally {
      ;(payload.config as { custom?: unknown }).custom = custom
    }
    // sendTemplate still works with the engine on.
    expect((await sendTemplate(payload, 'account-welcome', { siteName: 'A', to: 'x@example.com' }, { tenant: harness.tenantA.id })).status).toBe('sent')
  })
})
