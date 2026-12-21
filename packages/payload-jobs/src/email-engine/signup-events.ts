import type { DefaultParagraph, EmailTemplateEvent, EmailVariable } from './events'

/**
 * The emails of employer sign-up (PJ-29): an owner's invite, a join request to the existing
 * owner, and the duplicate notice to the site admin. One event per email an action sends, each
 * with its own per-tenant switch. The recipient is chosen on the server and passed as `doc.to`.
 *
 * The links open a page on the tenant's site with one button. Nothing happens on a GET, so a mail
 * scanner that follows the link cannot approve a request or accept an invite.
 */

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

const plain = (key: string, label: string): EmailVariable => ({
  key,
  label,
  resolve: (doc) => str(doc[key]),
})

const recipientOf = (field: string) => (doc: Record<string, unknown>) => str(doc[field]) || undefined

const hello: DefaultParagraph = ['Hello ', { variable: 'firstName' }, ',']

export const SIGNUP_EMAIL_EVENTS: EmailTemplateEvent[] = [
  {
    slug: 'organisation-invite',
    defaultBody: [
      [{ variable: 'inviterName' }, ' invited you to join ', { variable: 'organisationName' }, ' on ', { variable: 'siteName' }, '.'],
      ['Accept the invite: ', { variable: 'inviteLink' }],
      ['The link works once and expires on ', { variable: 'expiresAt' }, '.'],
    ],
    defaultSubject: 'You are invited to {{organisationName}}',
    label: 'Invite to an organisation (invitee)',
    recipient: recipientOf('to'),
    variables: [
      plain('inviterName', 'Invited by'),
      plain('organisationName', 'Organisation'),
      plain('siteName', 'Site name'),
      plain('inviteLink', 'Invite link'),
      plain('expiresAt', 'Link expires on'),
    ],
  },
  {
    slug: 'organisation-join-request',
    defaultBody: [
      hello,
      [
        { variable: 'requesterName' },
        ' (',
        { variable: 'requesterEmail' },
        ') signed up as ',
        { variable: 'requesterOrganisationName' },
        ' and wants to join ',
        { variable: 'organisationName' },
        '.',
      ],
      ['Approve (they and their jobs move into your organisation): ', { variable: 'approveLink' }],
      ['Deny: ', { variable: 'denyLink' }],
      ['The links expire on ', { variable: 'expiresAt' }, '.'],
    ],
    defaultSubject: '{{requesterName}} wants to join {{organisationName}}',
    label: 'Join request (existing owner)',
    recipient: recipientOf('to'),
    variables: [
      plain('firstName', 'First name'),
      plain('requesterName', 'Requester name'),
      plain('requesterEmail', 'Requester email'),
      plain('requesterOrganisationName', 'Requester’s organisation'),
      plain('organisationName', 'Organisation'),
      plain('approveLink', 'Approve link'),
      plain('denyLink', 'Deny link'),
      plain('expiresAt', 'Links expire on'),
    ],
  },
  {
    slug: 'organisation-possible-duplicate',
    defaultBody: [
      [
        { variable: 'organisationName' },
        ' signed up and looks like ',
        { variable: 'matchedName' },
        '. It is flagged as a possible duplicate: merge the two organisations, or clear the flag.',
      ],
      ['Signed up by: ', { variable: 'requesterEmail' }],
    ],
    defaultSubject: 'Possible duplicate organisation: {{organisationName}}',
    label: 'Possible duplicate organisation (site admin)',
    recipient: recipientOf('adminEmail'),
    variables: [
      plain('organisationName', 'Organisation'),
      plain('matchedName', 'Matches'),
      plain('requesterEmail', 'Signed up by'),
    ],
  },
]
