import { normaliseEmail } from './account-auth'
import { ORGANISATION_SIZES, ORGANISATION_TYPES, validateUrl } from './collections/organisations'

/**
 * The organisation profile an owner edits on /account/organisation (S-059, S-068, S-065): the
 * fields the form may write, how a submission is read, and what the page is shown. Pure, so the
 * rules are tested without a database. The endpoint in `account-jobs.ts` decides who may call.
 *
 * Deliberately not here: the approval, trust, duplicate and public-page switches (a tenant
 * admin's), the slug (the public address), billing terms other than the invoice email, and the
 * location and image pickers (those need the tenant's location tree and the media library).
 */

export const SOCIAL_NETWORKS = ['facebook', 'instagram', 'linkedin', 'x', 'youtube'] as const
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number]

const MAX = { about: 5000, name: 120, phone: 40, url: 300 } as const

export type OrganisationProfileInput = {
  about: null | string
  billingEmail: null | string
  name: string
  phone: null | string
  /** The owner asked for a public page. It can only be asked for, never withdrawn here. */
  requestPublicPage: boolean
  size: null | string
  socials: Record<SocialNetwork, null | string>
  type: null | string
  website: null | string
}

export type ProfileProblem = { field: string; message: string }

const text = (body: Record<string, unknown>, key: string): string => {
  const value = body[key]

  return typeof value === 'string' ? value.trim() : ''
}

/** Read a submission. Every field is optional text except the name; a blank clears the field. */
export const parseOrganisationProfile = (
  body: Record<string, unknown>,
): { input: OrganisationProfileInput; problems: ProfileProblem[] } => {
  const problems: ProfileProblem[] = []
  const bad = (field: string, message: string) => problems.push({ field, message })

  const name = text(body, 'name')
  if (!name) bad('name', 'Enter the organisation’s name.')
  else if (name.length > MAX.name) bad('name', `Use ${MAX.name} characters or fewer.`)

  const choice = (key: 'size' | 'type', allowed: readonly string[]): null | string => {
    const value = text(body, key)
    if (!value) return null
    if (!allowed.includes(value)) bad(key, 'Choose one of the options.')

    return value
  }

  const limited = (key: 'about' | 'phone', max: number): null | string => {
    const value = text(body, key)
    if (value.length > max) bad(key, `Use ${max} characters or fewer.`)

    return value || null
  }

  const link = (key: string, field = key): null | string => {
    const value = text(body, key)
    if (!value) return null
    if (value.length > MAX.url || validateUrl(value) !== true) {
      bad(field, 'Use a full web address starting with http:// or https://')
    }

    return value
  }

  const rawBilling = text(body, 'billingEmail')
  const billingEmail = rawBilling ? normaliseEmail(rawBilling) : null
  if (rawBilling && !billingEmail) bad('billingEmail', 'Enter a valid email address.')

  const input: OrganisationProfileInput = {
    about: limited('about', MAX.about),
    billingEmail,
    name,
    phone: limited('phone', MAX.phone),
    requestPublicPage: body.requestPublicPage === true || body.requestPublicPage === 'on',
    size: choice('size', ORGANISATION_SIZES),
    socials: Object.fromEntries(
      SOCIAL_NETWORKS.map((network) => [network, link(network, `socials.${network}`)]),
    ) as Record<SocialNetwork, null | string>,
    type: choice('type', ORGANISATION_TYPES),
    website: link('website'),
  }

  return { input, problems }
}

const str = (value: unknown): null | string => (typeof value === 'string' && value ? value : null)

export type PageState = 'live' | 'private' | 'requested'

/**
 * Where the public page stands, for the owner: `live` (visible on the site), `requested` (asked
 * for, waiting for a site manager) or `private`. The same rule the site's reads use: a possible
 * duplicate is never live, and approval counts only where the tenant requires it.
 */
export const pageStateOf = (
  organisation: Record<string, unknown>,
  { needsApproval }: { needsApproval: boolean },
): PageState => {
  const live =
    organisation.pageEnabled === true &&
    organisation.possibleDuplicate !== true &&
    (!needsApproval || organisation.approved === true)
  if (live) return 'live'

  return organisation.listingRequested === true ? 'requested' : 'private'
}

export type AccountOrganisation = {
  about: null | string
  billingEmail: null | string
  /** The cover image's address, when one is set and the file is populated. */
  cover: null | { alt: null | string; url: string }
  id: number | string
  /** The logo's address, when one is set and the file is populated. */
  logo: null | { alt: null | string; url: string }
  name: null | string
  page: PageState
  phone: null | string
  size: null | string
  slug: null | string
  socials: Record<SocialNetwork, null | string>
  type: null | string
  website: null | string
}

const imageOf = (value: unknown): null | { alt: null | string; url: string } => {
  if (!value || typeof value !== 'object') return null
  const { alt, url } = value as { alt?: unknown; url?: unknown }

  return typeof url === 'string' && url ? { alt: str(alt), url } : null
}

/** What the form shows. The approval, trust and duplicate flags, the tenant and the billing terms stay out. */
export const organisationView = (
  organisation: Record<string, unknown>,
  state: PageState,
): AccountOrganisation => {
  const socials = (organisation.socials ?? {}) as Record<string, unknown>

  return {
    about: str(organisation.about),
    billingEmail: str(organisation.billingEmail),
    cover: imageOf(organisation.cover),
    id: organisation.id as number | string,
    logo: imageOf(organisation.logo),
    name: str(organisation.name),
    page: state,
    phone: str(organisation.phone),
    size: str(organisation.size),
    slug: str(organisation.slug),
    socials: Object.fromEntries(SOCIAL_NETWORKS.map((network) => [network, str(socials[network])])) as Record<
      SocialNetwork,
      null | string
    >,
    type: str(organisation.type),
    website: str(organisation.website),
  }
}
