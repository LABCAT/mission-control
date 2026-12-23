import {
  EMPTY_ORGANISATION_FORM,
  loadOrganisation,
  ORGANISATION_PATH,
  saveOrganisation,
  SOCIAL_NETWORKS,
  type JobFormClient,
  type Organisation,
  type OrganisationForm,
  type OrganisationProblem,
} from '@mission-control/launchpad/account'
import { clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'

/**
 * The owner's organisation screen (S-059, S-065, S-068): edit the profile and the billing email,
 * and ask for a public page. The CMS keeps every rule (only the owner, only their own
 * organisation, never in a view-as session); these are plain Request to Response functions with
 * the environment passed in, so they run without a Worker and work with JavaScript off. The page
 * in `pages/account/organisation/` is a thin wrapper. The form never sends an id, tenant, slug or
 * any approval switch: the CMS has no way to read one from it.
 */
export type OrganisationEnv = { CMS_URL?: string; SITE_KEY?: string }

const clientFor = (env: OrganisationEnv): JobFormClient | null =>
  env.CMS_URL && env.SITE_KEY && siteTenant.slug
    ? { cmsUrl: env.CMS_URL, siteKey: env.SITE_KEY, tenantSlug: siteTenant.slug }
    : null

const isSecure = (request: Request): boolean => new URL(request.url).protocol === 'https:'

export type OrganisationPageResult =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { kind: 'forbidden' }
  | { kind: 'unavailable' }
  | {
      /** A key of `ORGANISATION_NOTICES` to show above the form, or null. */
      error: null | string
      kind: 'ready'
      organisation: Organisation
      problems: OrganisationProblem[]
    }

/** The limits of the form fields, read here only to stop a hostile post being forwarded whole. */
const MAX_FIELD = 6000

const readForm = (data: FormData): OrganisationForm & { requestPublicPage: boolean } => {
  const text = (name: string): string => {
    const value = data.get(name)

    return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim().slice(0, MAX_FIELD) : ''
  }

  return {
    about: text('about'),
    billingEmail: text('billingEmail'),
    name: text('name'),
    phone: text('phone'),
    requestPublicPage: data.get('requestPublicPage') === 'on',
    size: text('size'),
    socials: Object.fromEntries(SOCIAL_NETWORKS.map((network) => [network, text(network)])) as OrganisationForm['socials'],
    type: text('type'),
    website: text('website'),
  }
}

/**
 * `/account/organisation`: the page (GET) and its post (POST) in one, so a refused form comes
 * back with what was typed. A saved form goes back to the page with a `saved` notice.
 */
export const runOrganisationPage = async (request: Request, env: OrganisationEnv): Promise<OrganisationPageResult> => {
  const client = clientFor(env)
  if (!client) return { kind: 'unavailable' }

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(ORGANISATION_PATH) }

  const expired = (): OrganisationPageResult => ({
    cookies: clearSignInCookies({ secure: isSecure(request) }),
    kind: 'redirect',
    location: signInUrl(ORGANISATION_PATH),
  })

  const loaded = await loadOrganisation(client, token)
  if (!loaded.ok) {
    if (loaded.code === 'not_authenticated') return expired()
    if (loaded.code === 'forbidden' || loaded.code === 'not_found') return { kind: 'forbidden' }

    return { kind: 'unavailable' }
  }

  if (request.method !== 'POST') {
    const saved = new URL(request.url).searchParams.get('notice') === 'saved'

    return { error: saved ? 'saved' : null, kind: 'ready', organisation: loaded.organisation, problems: [] }
  }

  if (!isSameOriginPost(request)) return { kind: 'forbidden' }

  let data: FormData
  try {
    data = await request.formData()
  } catch {
    return { kind: 'forbidden' }
  }

  const { requestPublicPage, ...form } = readForm(data)
  const result = await saveOrganisation(client, token, { ...EMPTY_ORGANISATION_FORM, ...form, requestPublicPage })
  if (result.ok) return { cookies: [], kind: 'redirect', location: `${ORGANISATION_PATH}?notice=saved` }
  if (result.code === 'not_authenticated') return expired()
  if (result.code === 'forbidden' || result.code === 'not_found') return { kind: 'forbidden' }

  return {
    error: result.code,
    kind: 'ready',
    organisation: { ...loaded.organisation, form },
    problems: result.problems,
  }
}
