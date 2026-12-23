import {
  ALERTS_PATH,
  changePassword,
  getProfile,
  listMyAlerts,
  parseAlertId,
  PROFILE_PATH,
  removeMyAlert,
  saveProfile,
  SEEKER_NOTICES,
  SIGN_IN_OPTIONS_PATH,
  signOutOtherDevices,
  updateMyAlert,
  type Failure,
  type Profile,
  type Result,
  type SeekerAlert,
  type SeekerClient,
} from '@mission-control/launchpad/seeker-account'
import { clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'

/**
 * The seeker's own pages under /account (PJ-83): job alerts, profile and sign-in options. Plain
 * Request to Response functions with the environment passed in, so they run without a Worker and
 * the pages work with JavaScript off. The Astro files in `pages/account/` are thin wrappers.
 *
 * The seeker is whoever holds the `mc_session` cookie and the CMS decides what that means: it only
 * answers with that seeker's own data, and refuses writes in a view-as session. Nothing here picks
 * a user, an address or a tenant, and no id or secret goes in a URL. Every post answers with a 303
 * and a `notice` key that the page looks up in its own table.
 */
export type SeekerEnv = { CMS_URL?: string; SITE_KEY?: string }

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }

export const seekerClientFor = (env: SeekerEnv): null | SeekerClient =>
  env.CMS_URL?.trim() && env.SITE_KEY?.trim() && siteTenant.slug
    ? { cmsUrl: env.CMS_URL.trim(), siteKey: env.SITE_KEY.trim(), tenantSlug: siteTenant.slug }
    : null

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

const back = (path: string, notice: string): string => `${path}?notice=${notice}`

/** What to tell the seeker for a CMS failure: a key in `SEEKER_NOTICES`. */
const noticeKey = (code: Failure): string => (Object.hasOwn(SEEKER_NOTICES, code) ? code : 'unavailable')

export type SeekerPage<T> =
  | { kind: 'data'; value: T }
  | { kind: 'redirect'; location: string; cookies: string[] }
  | { kind: 'seekers-only' }
  | { kind: 'unavailable' }

/** Loads one page's data for the signed-in seeker, or says where to go. */
const loadPage = async <T>(
  request: Request,
  env: SeekerEnv,
  path: string,
  load: (client: SeekerClient, token: string) => Promise<Result<T>>,
): Promise<SeekerPage<T>> => {
  const client = seekerClientFor(env)
  if (!client) return { kind: 'unavailable' }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(path) }

  const result = await load(client, token)
  if (result.ok) return { kind: 'data', value: result.value }
  if (result.code === 'not_authenticated') {
    const secure = new URL(request.url).protocol === 'https:'

    return { cookies: clearSignInCookies({ secure }), kind: 'redirect', location: signInUrl(path) }
  }
  if (result.code === 'not_seeker') return { kind: 'seekers-only' }
  // A site without the alerts add-on has no alerts page to show.
  if (result.code === 'alerts_disabled') return { kind: 'unavailable' }

  return { kind: 'unavailable' }
}

export const loadAlertsPage = (request: Request, env: SeekerEnv): Promise<SeekerPage<SeekerAlert[]>> =>
  loadPage(request, env, ALERTS_PATH, listMyAlerts)

export const loadProfilePage = (request: Request, env: SeekerEnv): Promise<SeekerPage<Profile>> =>
  loadPage(request, env, PROFILE_PATH, getProfile)

export const loadSignInOptionsPage = (request: Request, env: SeekerEnv): Promise<SeekerPage<Profile>> =>
  loadPage(request, env, SIGN_IN_OPTIONS_PATH, getProfile)

const text = (form: FormData, name: string): string => {
  const value = form.get(name)

  return typeof value === 'string' ? value : ''
}

export type SeekerAction = 'alert-remove' | 'alert-update' | 'password' | 'profile' | 'sign-out-others'

const PAGES: Record<SeekerAction, string> = {
  'alert-remove': ALERTS_PATH,
  'alert-update': ALERTS_PATH,
  password: SIGN_IN_OPTIONS_PATH,
  profile: PROFILE_PATH,
  'sign-out-others': SIGN_IN_OPTIONS_PATH,
}

export const isSeekerAction = (value: unknown): value is SeekerAction =>
  typeof value === 'string' && Object.hasOwn(PAGES, value)

/** The posts behind the forms. Same origin only, one action per route. */
export const handleSeekerPost = async (
  request: Request,
  env: SeekerEnv,
  action: SeekerAction,
): Promise<Response> => {
  if (!isSameOriginPost(request)) return refused(403, 'This request is not allowed.')

  const client = seekerClientFor(env)
  if (!client) return refused(503, 'Your account is not available right now.')

  const page = PAGES[action]
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return redirect(signInUrl(page))

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return refused(400, 'This request is not valid.')
  }

  let result: Result<unknown>
  let done: string
  switch (action) {
    case 'alert-remove': {
      const id = parseAlertId(form.get('id'))
      if (!id) return refused(400, 'This request is not valid.')
      result = await removeMyAlert(client, token, id)
      done = 'alert_removed'
      break
    }
    case 'alert-update': {
      const id = parseAlertId(form.get('id'))
      const frequency = text(form, 'frequency')
      const active = text(form, 'active')
      if (!id || (frequency !== 'daily' && frequency !== 'weekly') || (active !== 'true' && active !== 'false')) {
        return refused(400, 'This request is not valid.')
      }
      result = await updateMyAlert(client, token, id, { active: active === 'true', frequency })
      done = 'alert_saved'
      break
    }
    case 'password': {
      const newPassword = text(form, 'newPassword')
      // A typo in the confirmation is caught here, before anything changes.
      if (newPassword !== text(form, 'confirmPassword')) return redirect(back(page, 'password_mismatch'))
      result = await changePassword(client, token, { currentPassword: text(form, 'currentPassword'), newPassword })
      done = 'password_changed'
      break
    }
    case 'profile': {
      result = await saveProfile(client, token, { firstName: text(form, 'firstName'), lastName: text(form, 'lastName') })
      done = 'profile_saved'
      break
    }
    case 'sign-out-others': {
      result = await signOutOtherDevices(client, token)
      done = 'signed_out_others'
      break
    }
  }

  if (result.ok) return redirect(back(page, done))
  if (result.code === 'not_authenticated') {
    return redirect(signInUrl(page), clearSignInCookies({ secure: new URL(request.url).protocol === 'https:' }))
  }
  // Already gone (a second tab): the list is the answer.
  if (action === 'alert-remove' && result.code === 'not_found') return redirect(page)

  return redirect(back(page, noticeKey(result.code)))
}
