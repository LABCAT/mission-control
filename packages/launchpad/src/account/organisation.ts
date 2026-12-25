import type { JobFormClient } from './job-form'

/**
 * The owner's organisation screen (S-059, S-065, S-068): read the profile, save it, and ask for a
 * public page. The CMS keeps every rule: only the owner, only their own organisation, never in a
 * view-as session. This forwards the signed-in session's request and turns the answer into
 * something a page can show. The approval, trust and billing-terms switches are not here.
 */

export const ORGANISATION_PATH = '/account/organisation'

export const SOCIAL_NETWORKS = ['facebook', 'instagram', 'linkedin', 'x', 'youtube'] as const
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number]

export type OrganisationPage = 'live' | 'private' | 'requested'

/** What the owner edits. Every value is text; an empty string clears the field. */
export type OrganisationForm = {
  about: string
  billingEmail: string
  name: string
  phone: string
  size: string
  socials: Record<SocialNetwork, string>
  type: string
  website: string
}

export const EMPTY_ORGANISATION_FORM: OrganisationForm = {
  about: '',
  billingEmail: '',
  name: '',
  phone: '',
  size: '',
  socials: { facebook: '', instagram: '', linkedin: '', x: '', youtube: '' },
  type: '',
  website: '',
}

export type SelectOption = { label: string; value: string }

export type OrganisationImageKind = 'cover' | 'logo'
export const ORGANISATION_IMAGE_KINDS: readonly OrganisationImageKind[] = ['logo', 'cover']

/** A stored image, as the page shows it. */
export type OrganisationImage = { alt: null | string; url: string }

export type Organisation = {
  form: OrganisationForm
  images: Record<OrganisationImageKind, null | OrganisationImage>
  options: { sizes: SelectOption[]; types: SelectOption[] }
  page: OrganisationPage
  /** The page address, for a link once the page is live. */
  slug: null | string
}

export type OrganisationFailure =
  | 'forbidden'
  | 'invalid_organisation'
  | 'invalid_request'
  | 'not_authenticated'
  | 'not_found'
  | 'rate_limited'
  | 'unavailable'
  | 'view_as_blocked'

export type OrganisationProblem = { field: string; message: string }

type CmsResult = { body: null | Record<string, any>; status: number }

const call = async (
  client: JobFormClient,
  token: string,
  method: 'DELETE' | 'GET' | 'POST',
  body?: FormData | Record<string, unknown>,
  path = 'organisation',
): Promise<CmsResult> => {
  try {
    const response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/tenants/${encodeURIComponent(client.tenantSlug)}/account/${path}`,
      {
        // A file goes as multipart: the runtime sets the content type and its boundary.
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
        headers: {
          authorization: `Bearer ${token}`,
          ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }),
          'x-site-key': client.siteKey,
        },
        method,
      },
    )

    return { body: (await response.json().catch(() => null)) as CmsResult['body'], status: response.status }
  } catch {
    return { body: null, status: 0 }
  }
}

const failureOf = ({ body, status }: CmsResult): OrganisationFailure => {
  const code = body?.error?.code
  if (code === 'invalid_organisation' || code === 'view_as_blocked') return code
  if (status === 401) return 'not_authenticated'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not_found'
  if (status === 429) return 'rate_limited'

  return status === 400 ? 'invalid_request' : 'unavailable'
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const optionsOf = (value: unknown): SelectOption[] =>
  Array.isArray(value)
    ? value.flatMap((entry: Record<string, unknown>) =>
        typeof entry?.value === 'string' && typeof entry.label === 'string' ? [{ label: entry.label, value: entry.value }] : [],
      )
    : []

export const formOf = (organisation: Record<string, any>): OrganisationForm => ({
  about: text(organisation.about),
  billingEmail: text(organisation.billingEmail),
  name: text(organisation.name),
  phone: text(organisation.phone),
  size: text(organisation.size),
  socials: Object.fromEntries(
    SOCIAL_NETWORKS.map((network) => [network, text(organisation.socials?.[network])]),
  ) as OrganisationForm['socials'],
  type: text(organisation.type),
  website: text(organisation.website),
})

const imageOf = (value: unknown): null | OrganisationImage => {
  const { alt, url } = (value ?? {}) as { alt?: unknown; url?: unknown }

  return typeof url === 'string' && url ? { alt: typeof alt === 'string' && alt ? alt : null, url } : null
}

const viewOf = (organisation: Record<string, any>, result: CmsResult): Organisation => ({
  form: formOf(organisation),
  images: { cover: imageOf(organisation.cover), logo: imageOf(organisation.logo) },
  options: { sizes: optionsOf(result.body?.options?.sizes), types: optionsOf(result.body?.options?.types) },
  page: organisation.page === 'live' || organisation.page === 'requested' ? organisation.page : 'private',
  slug: typeof organisation.slug === 'string' && organisation.slug ? organisation.slug : null,
})

export type LoadOrganisationResult = { ok: true; organisation: Organisation } | { code: OrganisationFailure; ok: false }

export const loadOrganisation = async (client: JobFormClient, token: string): Promise<LoadOrganisationResult> => {
  const result = await call(client, token, 'GET')
  const organisation = result.body?.organisation
  if (result.status !== 200 || !organisation || typeof organisation !== 'object') {
    return { code: failureOf(result), ok: false }
  }

  return {
    ok: true,
    organisation: viewOf(organisation, result),
  }
}

const problemsOf = (result: CmsResult): OrganisationProblem[] =>
  Array.isArray(result.body?.error?.problems)
    ? result.body.error.problems.flatMap((problem: Record<string, unknown>) =>
        typeof problem?.field === 'string' && typeof problem.message === 'string'
          ? [{ field: problem.field, message: problem.message }]
          : [],
      )
    : []

/** Upload (or replace) the organisation's logo or cover. The CMS checks the bytes and who owns the file. */
export const uploadOrganisationImage = async (
  client: JobFormClient,
  token: string,
  kind: OrganisationImageKind,
  file: File,
): Promise<SaveOrganisationResult> => {
  const body = new FormData()
  body.set(kind, file)
  const result = await call(client, token, 'POST', body, `organisation/${kind}`)
  if (result.status === 200 && result.body?.organisation) return { ok: true }

  return { code: failureOf(result), ok: false, problems: problemsOf(result) }
}

/** Take the logo or cover off the organisation. */
export const removeOrganisationImage = async (
  client: JobFormClient,
  token: string,
  kind: OrganisationImageKind,
): Promise<SaveOrganisationResult> => {
  const result = await call(client, token, 'DELETE', undefined, `organisation/${kind}`)
  if (result.status === 200 && result.body?.organisation) return { ok: true }

  return { code: failureOf(result), ok: false, problems: problemsOf(result) }
}

export type SaveOrganisationResult =
  | { ok: true }
  | { code: OrganisationFailure; ok: false; problems: OrganisationProblem[] }

/** Save the form, and ask for a public page when `requestPublicPage` is set. The CMS checks it again. */
export const saveOrganisation = async (
  client: JobFormClient,
  token: string,
  input: OrganisationForm & { requestPublicPage?: boolean },
): Promise<SaveOrganisationResult> => {
  const { socials, ...rest } = input
  const result = await call(client, token, 'POST', { ...rest, ...socials })
  if (result.status === 200 && result.body?.organisation) return { ok: true }

  return { code: failureOf(result), ok: false, problems: problemsOf(result) }
}

/** What the page says: one place, so the page and the tests agree. */
export const ORGANISATION_NOTICES: Record<string, string> = {
  forbidden: 'Only the owner of the organisation can change its profile.',
  invalid_organisation: 'Check the form and try again.',
  invalid_request: 'That request was not valid.',
  not_found: 'We could not find your organisation.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  image_saved: 'Your image was saved.',
  image_removed: 'Your image was removed.',
  saved: 'Your organisation was saved.',
  unavailable: 'Something went wrong. Try again in a few minutes.',
  view_as_blocked: 'The organisation cannot be changed while viewing as a user.',
}
