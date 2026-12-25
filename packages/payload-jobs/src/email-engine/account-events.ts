import type { DefaultParagraph, EmailTemplateEvent, EmailVariable } from './events'

/**
 * The account emails (PJ-126, S-108): verify your address, reset your password, the sign-in code
 * (PJ-142) and the welcome after the address is confirmed. They replace Payload's default text and the inline HTML
 * `account-auth` used before, so the text, the sender and the branding are the tenant's.
 *
 * None of them carries a password. The links open a page on the tenant's site; the verify and
 * reset tokens work once (Payload spends them), and a mail scanner that opens the link changes
 * nothing because the page posts the token.
 */

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

const plain = (key: string, label: string): EmailVariable => ({
  key,
  label,
  resolve: (doc) => str(doc[key]),
})

const recipientOf = (field: string) => (doc: Record<string, unknown>) => str(doc[field]) || undefined

const hello: DefaultParagraph = ['Hello ', { variable: 'firstName' }, ',']

export const ACCOUNT_EMAIL_EVENTS: EmailTemplateEvent[] = [
  {
    slug: 'account-verify-email',
    // No first name: anyone can register an address with any name, and this email goes to that
    // address before it is confirmed.
    defaultBody: [
      ['Hello,'],
      ['Confirm your email address to finish creating your ', { variable: 'siteName' }, ' account.'],
      ['Verify my email: ', { variable: 'verifyLink' }],
      ['If you did not create an account, you can ignore this email.'],
    ],
    defaultSubject: 'Verify your email for {{siteName}}',
    mustSend: true,
    label: 'Verify your email (new account)',
    recipient: recipientOf('to'),
    variables: [
      plain('siteName', 'Site name'),
      plain('verifyLink', 'Verify link'),
    ],
  },
  {
    slug: 'account-password-reset',
    defaultBody: [
      ['Hello,'],
      ['Use this link to choose a new password for your ', { variable: 'siteName' }, ' account. It expires in an hour and works once.'],
      ['Reset my password: ', { variable: 'resetLink' }],
      ['If you did not ask for this, you can ignore this email. Your password has not changed.'],
    ],
    defaultSubject: 'Reset your {{siteName}} password',
    // No first name, for the same reason as the verify email: the name can come from a sign-up
    // someone made with another person's address.
    mustSend: true,
    label: 'Password reset',
    recipient: recipientOf('to'),
    variables: [
      plain('siteName', 'Site name'),
      plain('resetLink', 'Reset link'),
    ],
  },
  {
    slug: 'account-sign-in-code',
    // No first name, for the same reason as the verify email. The code and the link both work once.
    defaultBody: [
      ['Your ', { variable: 'siteName' }, ' sign-in code is ', { variable: 'code' }, '.'],
      ['Or sign in on this device: ', { variable: 'link' }],
      [
        'The code and the link work once and expire in ',
        { variable: 'expiresInMinutes' },
        ' minutes. If you did not ask for this, you can ignore this email.',
      ],
    ],
    defaultSubject: 'Your {{siteName}} sign-in code: {{code}}',
    mustSend: true,
    label: 'Sign-in code',
    recipient: recipientOf('to'),
    variables: [
      plain('siteName', 'Site name'),
      plain('code', 'Sign-in code'),
      plain('link', 'Sign-in link'),
      plain('expiresInMinutes', 'Minutes until it expires'),
    ],
  },
  {
    slug: 'account-welcome',
    defaultBody: [
      hello,
      ['Welcome to ', { variable: 'siteName' }, '. Your email address is confirmed and your account is ready.'],
      ['Sign in: ', { variable: 'signInLink' }],
    ],
    defaultSubject: 'Welcome to {{siteName}}',
    label: 'Welcome (after the address is confirmed)',
    recipient: recipientOf('to'),
    variables: [
      plain('firstName', 'First name'),
      plain('siteName', 'Site name'),
      plain('signInLink', 'Sign-in link'),
    ],
  },
]
