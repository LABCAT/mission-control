import type { ViewAsClient } from '../view-as'

/**
 * The seeker's own account pages (PJ-83): job alerts, profile and sign-in options. A typed client
 * for the CMS endpoints under `/api/tenants/:slug/account/`, called server-side with the site key
 * and the seeker's session token. The CMS answers for the signed-in seeker only: nothing here
 * names a user, an address or a tenant other than the site's own.
 */
export const ALERTS_PATH = '/account/alerts'
export const PROFILE_PATH = '/account/profile'
export const SIGN_IN_OPTIONS_PATH = '/account/sign-in-options'

export type SeekerClient = ViewAsClient

export type Failure =
  | 'alerts_disabled'
  | 'invalid_name'
  | 'invalid_password'
  | 'not_authenticated'
  | 'not_found'
  | 'not_seeker'
  | 'too_many_requests'
  | 'unavailable'
  | 'view_as_blocked'
  | 'wrong_password'

export type Result<T> = { ok: true; value: T } | { code: Failure; ok: false }

const KNOWN: readonly string[] = [
  'alerts_disabled',
  'invalid_name',
  'invalid_password',
  'not_found',
  'too_many_requests',
  'view_as_blocked',
  'wrong_password',
]

/**
 * Where the alerts add-on serves a seeker's own alerts: under its own `alerts` base path, not the
 * account one (`/api/tenants/:slug/alerts/account/alerts`). A wrong path here answered 404, which
 * the page showed as "not available right now" for every seeker (PJ-141).
 */
const ALERTS_API = 'alerts/account/alerts'

const call = async (
  client: SeekerClient,
  token: string,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
): Promise<Result<Record<string, any>>> => {
  let response: Response
  try {
    response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/tenants/${encodeURIComponent(client.tenantSlug)}/${path}`,
      {
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-site-key': client.siteKey,
        },
        method,
        signal: AbortSignal.timeout(5_000),
      },
    )
  } catch {
    return { code: 'unavailable', ok: false }
  }

  const data = (await response.json().catch(() => null)) as null | Record<string, any>
  if (response.ok && data) return { ok: true, value: data }

  const code = data?.error?.code
  if (typeof code === 'string' && KNOWN.includes(code)) return { code: code as Failure, ok: false }
  if (response.status === 401) return { code: 'not_authenticated', ok: false }
  if (response.status === 403) return { code: 'not_seeker', ok: false }
  if (response.status === 404) return { code: 'not_found', ok: false }

  return { code: 'unavailable', ok: false }
}

const map = <T>(result: Result<Record<string, any>>, pick: (value: Record<string, any>) => null | T): Result<T> => {
  if (!result.ok) return result
  const value = pick(result.value)

  return value === null ? { code: 'unavailable', ok: false } : { ok: true, value }
}

// --- Profile and sign-in options -------------------------------------------------------------

export type Profile = { email: string; firstName: null | string; lastName: null | string }

const profileOf = (value: Record<string, any>): null | Profile => {
  const profile = value.profile
  if (!profile || typeof profile.email !== 'string') return null

  return {
    email: profile.email,
    firstName: typeof profile.firstName === 'string' ? profile.firstName : null,
    lastName: typeof profile.lastName === 'string' ? profile.lastName : null,
  }
}

export const getProfile = async (client: SeekerClient, token: string): Promise<Result<Profile>> =>
  map(await call(client, token, 'GET', 'account/profile'), profileOf)

export const saveProfile = async (
  client: SeekerClient,
  token: string,
  input: { firstName: string; lastName: string },
): Promise<Result<Profile>> => map(await call(client, token, 'POST', 'account/profile', input), profileOf)

export const changePassword = async (
  client: SeekerClient,
  token: string,
  input: { currentPassword: string; newPassword: string },
): Promise<Result<true>> => map(await call(client, token, 'POST', 'account/password', input), () => true as const)

export const signOutOtherDevices = async (client: SeekerClient, token: string): Promise<Result<true>> =>
  map(await call(client, token, 'POST', 'account/sign-out-others', {}), () => true as const)

// --- Job alerts -----------------------------------------------------------------------------

export type AlertFrequency = 'daily' | 'weekly'

export type SeekerAlert = {
  active: boolean
  confirmed: boolean
  frequency: AlertFrequency
  id: number | string
  summary: string
}

const alertOf = (value: unknown): null | SeekerAlert => {
  const alert = value as Record<string, any> | null
  if (!alert || (typeof alert.id !== 'string' && typeof alert.id !== 'number')) return null

  return {
    active: alert.active !== false,
    confirmed: alert.confirmed === true,
    frequency: alert.frequency === 'weekly' ? 'weekly' : 'daily',
    id: alert.id,
    summary: typeof alert.summary === 'string' && alert.summary ? alert.summary : 'All jobs',
  }
}

export const listMyAlerts = async (client: SeekerClient, token: string): Promise<Result<SeekerAlert[]>> =>
  map(await call(client, token, 'GET', ALERTS_API), (value) =>
    Array.isArray(value.alerts) ? value.alerts.flatMap((alert: unknown) => alertOf(alert) ?? []) : null,
  )

export const updateMyAlert = async (
  client: SeekerClient,
  token: string,
  id: number | string,
  patch: { active?: boolean; frequency?: AlertFrequency },
): Promise<Result<SeekerAlert>> =>
  map(await call(client, token, 'POST', `${ALERTS_API}/update`, { id, ...patch }), (value) => alertOf(value.alert))

export const removeMyAlert = async (client: SeekerClient, token: string, id: number | string): Promise<Result<true>> =>
  map(await call(client, token, 'POST', `${ALERTS_API}/remove`, { id }), () => true as const)

/** A form field that is an alert or job id: a short token, never a path. */
export const parseAlertId = (value: unknown): null | string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null

/** What a page says after one of these forms: one table, so a link cannot make a page say anything else. */
export const SEEKER_NOTICES: Record<string, string> = {
  alert_removed: 'The alert was deleted.',
  alert_saved: 'The alert was updated.',
  alerts_disabled: 'Job alerts are not available on this site.',
  invalid_name: 'A name can be up to 100 characters.',
  invalid_password: 'Choose a new password of 8 to 128 characters.',
  invalid_request: 'That request was not valid.',
  not_found: 'We could not find that.',
  not_seeker: 'This page is for job seeker accounts.',
  password_changed: 'Your password was changed, and your other devices were signed out.',
  password_mismatch: 'The two new passwords are not the same.',
  profile_saved: 'Your details were saved.',
  signed_out_others: 'Your other devices were signed out.',
  too_many_requests: 'Too many attempts. Try again in a few minutes.',
  unavailable: 'Something went wrong. Try again in a few minutes.',
  view_as_blocked: 'Nothing can be changed while viewing as a user.',
  wrong_password: 'The current password is not correct.',
}

export const noticeFor = (key: null | string): null | string =>
  key && Object.hasOwn(SEEKER_NOTICES, key) ? SEEKER_NOTICES[key]! : null
