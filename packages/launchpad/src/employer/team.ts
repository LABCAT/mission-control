import type { SignInClient } from '../sign-in'

/**
 * The owner's team screen (PJ-82, S-060): list members and open invites, invite a colleague,
 * revoke an invite, change a member's switches and remove a member. The CMS (PJ-29) decides who
 * may do what: only the organisation's owner, never on another organisation. This forwards the
 * signed-in session's request and turns the answer into something a page can show.
 */

export const TEAM_PATH = '/account/team'

export type TeamMember = {
  canBuy: boolean
  email: string
  firstName: null | string
  id: number | string
  lastName: null | string
  role: 'member' | 'owner'
  useCredits: boolean
}

export type TeamInvite = {
  canBuy: boolean
  createdAt: string
  email: string
  expiresAt: string
  id: string
  useCredits: boolean
}

export type Team = { invites: TeamInvite[]; members: TeamMember[] }

export type TeamFailure =
  | 'already_member'
  | 'disposable_email'
  | 'forbidden'
  | 'invalid_request'
  | 'members_disabled'
  | 'not_authenticated'
  | 'not_found'
  | 'rate_limited'
  | 'too_many_invites'
  | 'unavailable'
  | 'view_as_blocked'

const KNOWN: readonly string[] = [
  'already_member',
  'disposable_email',
  'forbidden',
  'invalid_request',
  'members_disabled',
  'not_found',
  'too_many_invites',
  'view_as_blocked',
]

/** An invite id is 16 hex characters; a member id is a number or a short token. Nothing else reaches a path. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/

type CmsResult = { body: null | Record<string, any>; status: number }

const call = async (
  client: SignInClient,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<CmsResult> => {
  try {
    const response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/tenants/${encodeURIComponent(client.tenantSlug)}/organisation/${path}`,
      {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-site-key': client.siteKey },
        method,
      },
    )

    return { body: (await response.json().catch(() => null)) as CmsResult['body'], status: response.status }
  } catch {
    return { body: null, status: 0 }
  }
}

const failureOf = ({ body, status }: CmsResult): TeamFailure => {
  const code = body?.error?.code
  if (typeof code === 'string' && KNOWN.includes(code)) return code as TeamFailure
  if (status === 401) return 'not_authenticated'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 429) return 'rate_limited'

  return status === 400 ? 'invalid_request' : 'unavailable'
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const textOrNull = (value: unknown): null | string => (typeof value === 'string' && value ? value : null)

export type TeamResult = { ok: true; team: Team } | { code: TeamFailure; ok: false }

/** The members and open invites, only the fields the page shows. */
export const loadTeam = async (client: SignInClient, token: string): Promise<TeamResult> => {
  const [members, invites] = await Promise.all([call(client, token, 'GET', 'members'), call(client, token, 'GET', 'invites')])
  if (members.status !== 200 || !Array.isArray(members.body?.members)) return { code: failureOf(members), ok: false }
  if (invites.status !== 200 || !Array.isArray(invites.body?.invites)) return { code: failureOf(invites), ok: false }

  return {
    ok: true,
    team: {
      invites: invites.body.invites.map((invite: Record<string, any>) => ({
        canBuy: invite.canBuy === true,
        createdAt: text(invite.createdAt),
        email: text(invite.email),
        expiresAt: text(invite.expiresAt),
        id: text(invite.id),
        useCredits: invite.useCredits !== false,
      })),
      members: members.body.members.map((member: Record<string, any>) => ({
        canBuy: member.canBuy === true,
        email: text(member.email),
        firstName: textOrNull(member.firstName),
        id: member.id,
        lastName: textOrNull(member.lastName),
        role: member.role === 'owner' ? 'owner' : 'member',
        useCredits: member.useCredits !== false,
      })),
    },
  }
}

export type TeamActionResult = { ok: true } | { code: TeamFailure; ok: false }

const done = (result: CmsResult, okStatuses: number[] = [200]): TeamActionResult =>
  okStatuses.includes(result.status) ? { ok: true } : { code: failureOf(result), ok: false }

export const inviteColleague = async (
  client: SignInClient,
  token: string,
  input: { canBuy: boolean; email: string; useCredits: boolean },
): Promise<TeamActionResult> =>
  done(await call(client, token, 'POST', 'invites', input), [201])

export const revokeInvite = async (client: SignInClient, token: string, id: string): Promise<TeamActionResult> =>
  SAFE_ID.test(id) ? done(await call(client, token, 'POST', `invites/${id}/revoke`)) : { code: 'invalid_request', ok: false }

export const removeMember = async (client: SignInClient, token: string, id: string): Promise<TeamActionResult> =>
  SAFE_ID.test(id) ? done(await call(client, token, 'POST', `members/${id}/remove`)) : { code: 'invalid_request', ok: false }

export const setMemberPermissions = async (
  client: SignInClient,
  token: string,
  id: string,
  input: { canBuy: boolean; useCredits: boolean },
): Promise<TeamActionResult> =>
  SAFE_ID.test(id) ? done(await call(client, token, 'POST', `members/${id}/permissions`, input)) : { code: 'invalid_request', ok: false }

/** What the team page says: one place, so the page and the tests agree. */
export const TEAM_NOTICES: Record<string, string> = {
  already_member: 'That person is already in your organisation.',
  disposable_email: 'Use a work or personal email address, not a temporary one.',
  forbidden: 'Only the owner of the organisation can manage the team.',
  invalid_request: 'That request was not valid. Check the email address.',
  invited: 'The invite was sent.',
  members_disabled: 'This site does not allow inviting colleagues.',
  not_found: 'We could not find that person or invite.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  removed: 'The member was removed from your organisation.',
  revoked: 'The invite was revoked. Its link no longer works.',
  saved: 'The permissions were saved.',
  too_many_invites: 'Revoke an open invite before sending another.',
  unavailable: 'Something went wrong. Try again in a few minutes.',
  view_as_blocked: 'The team cannot be changed while viewing as a user.',
}
