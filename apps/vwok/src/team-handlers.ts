import {
  inviteColleague,
  loadTeam,
  removeMember,
  revokeInvite,
  setMemberPermissions,
  TEAM_NOTICES,
  TEAM_PATH,
  type Team,
  type TeamActionResult,
  type TeamFailure,
} from '@mission-control/launchpad/employer'
import { clearSignInCookies, signInUrl, type SignInClient } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'

/**
 * The owner's team screen (PJ-82, S-060): the page loader and the form posts behind it. Plain
 * Request to Response functions with the environment passed in, so they run without a Worker and
 * work with JavaScript off. The Astro page and endpoint in `pages/account/team/` are thin wrappers.
 *
 * Every post answers with a 303 back to the page and a `notice` key, never text, so a link cannot
 * make the page say anything it chose. The CMS decides who may manage the team (only the owner).
 */
export type TeamEnv = { CMS_URL?: string; SITE_KEY?: string }

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }

const clientFor = (env: TeamEnv): null | SignInClient =>
  env.CMS_URL && env.SITE_KEY && siteTenant.slug
    ? { cmsUrl: env.CMS_URL, siteKey: env.SITE_KEY, tenantSlug: siteTenant.slug }
    : null

const isSecure = (request: Request): boolean => new URL(request.url).protocol === 'https:'

const redirect = (location: string, cookies: string[] = []): Response => {
  const headers = new Headers({ ...NO_STORE, location })
  for (const cookie of cookies) headers.append('set-cookie', cookie)

  return new Response(null, { headers, status: 303 })
}

const refused = (status: number, message: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${message}</title><p>${message}</p>`,
    { headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' }, status },
  )

/** Is this a notice the page knows? The page only ever prints text from its own table. */
export const teamNoticeText = (key: null | string): null | string =>
  key && Object.hasOwn(TEAM_NOTICES, key) ? TEAM_NOTICES[key]! : null

export type TeamPage =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { kind: 'forbidden' }
  | { kind: 'ready'; team: Team }
  | { kind: 'unavailable' }

/** What `/account/team` shows: the team, or where to go to sign in. */
export const loadTeamPage = async (request: Request, env: TeamEnv): Promise<TeamPage> => {
  const client = clientFor(env)
  if (!client) return { kind: 'unavailable' }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(TEAM_PATH) }

  const result = await loadTeam(client, token)
  if (result.ok) return { kind: 'ready', team: result.team }
  if (result.code === 'not_authenticated') {
    return { cookies: clearSignInCookies({ secure: isSecure(request) }), kind: 'redirect', location: signInUrl(TEAM_PATH) }
  }
  if (result.code === 'forbidden' || result.code === 'not_found') return { kind: 'forbidden' }

  return { kind: 'unavailable' }
}

export const TEAM_ACTIONS = ['invite', 'permissions', 'remove', 'revoke'] as const
export type TeamAction = (typeof TEAM_ACTIONS)[number]

export const isTeamAction = (value: unknown): value is TeamAction =>
  typeof value === 'string' && (TEAM_ACTIONS as readonly string[]).includes(value)

const SUCCESS: Record<TeamAction, string> = { invite: 'invited', permissions: 'saved', remove: 'removed', revoke: 'revoked' }

/** The posts behind the team page: invite, revoke an invite, change a member's switches, remove a member. */
export const handleTeamAction = async (request: Request, env: TeamEnv, action: string): Promise<Response> => {
  if (!isSameOriginPost(request)) return refused(403, 'This request is not allowed.')
  if (!isTeamAction(action)) return refused(404, 'Not found.')

  const client = clientFor(env)
  if (!client) return refused(503, 'The account area is not configured.')

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return refused(400, 'This request is not valid.')
  }
  const field = (name: string, max = 254): string => {
    const value = form.get(name)

    return typeof value === 'string' ? value.trim().slice(0, max) : ''
  }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return redirect(signInUrl(TEAM_PATH))

  // A switch is on when its box is ticked: an unticked box sends nothing.
  const useCredits = form.get('useCredits') === 'on'
  const canBuy = form.get('canBuy') === 'on'
  const id = field('id', 64)

  let result: TeamActionResult
  if (action === 'invite') {
    const email = field('email').toLowerCase()
    result = email ? await inviteColleague(client, token, { canBuy, email, useCredits }) : { code: 'invalid_request', ok: false }
  } else if (action === 'revoke') result = await revokeInvite(client, token, id)
  else if (action === 'remove') result = await removeMember(client, token, id)
  else result = await setMemberPermissions(client, token, id, { canBuy, useCredits })

  if (result.ok) return redirect(`${TEAM_PATH}?notice=${SUCCESS[action]}`)
  if (result.code === 'not_authenticated') {
    return redirect(signInUrl(TEAM_PATH), clearSignInCookies({ secure: isSecure(request) }))
  }

  return redirect(`${TEAM_PATH}?notice=${result.code satisfies TeamFailure}`)
}
