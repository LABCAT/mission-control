import type { Field } from 'payload'

/**
 * Per-tenant switches for employer sign-up (PJ-29). Every default is vwok's legacy behaviour or
 * the decision of 18/19 Nov: sign-up never blocks a paying employer, a name match is flagged and
 * the existing owner is asked, colleagues join by owner invite only, disposable addresses are
 * refused.
 */

export const ORGANISATION_KINDS = ['employer', 'agency'] as const
export type OrganisationKind = (typeof ORGANISATION_KINDS)[number]

export const DUPLICATE_HANDLING_MODES = ['flag-and-ask', 'flag', 'off'] as const
export type DuplicateHandling = (typeof DUPLICATE_HANDLING_MODES)[number]

const DUPLICATE_HANDLING_LABELS: Record<DuplicateHandling, string> = {
  flag: 'Flag the organisation only (a site manager merges it)',
  'flag-and-ask': 'Flag it and ask the existing owner to approve a join request',
  off: 'Do not look for duplicates',
}

export const EMPLOYER_SIGNUP_FIELD = 'employerSignup'

export const DEFAULT_INVITE_DAYS = 7
export const DEFAULT_JOIN_REQUEST_DAYS = 14
export const MAX_REQUEST_DAYS = 90

export type EmployerSignupSettings = {
  /** Owners may invite colleagues (S-060). Off: nobody can join an organisation but its owner. */
  allowMembers: boolean
  blockDisposableEmails: boolean
  /** What the sign-up form asks first when the visitor does not choose. */
  defaultKind: OrganisationKind
  duplicateHandling: DuplicateHandling
  /** Lower-case domains refused on top of the built-in list. */
  extraDisposableDomains: string[]
  inviteDays: number
  joinRequestDays: number
}

export const DEFAULT_EMPLOYER_SIGNUP_SETTINGS: EmployerSignupSettings = {
  allowMembers: true,
  blockDisposableEmails: true,
  defaultKind: 'employer',
  duplicateHandling: 'flag-and-ask',
  extraDisposableDomains: [],
  inviteDays: DEFAULT_INVITE_DAYS,
  joinRequestDays: DEFAULT_JOIN_REQUEST_DAYS,
}

const days = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.min(MAX_REQUEST_DAYS, Math.floor(value))
    : fallback

/** Domains typed one per line or separated by commas or spaces; junk is dropped. */
export const parseDomainList = (value: unknown): string[] =>
  typeof value === 'string'
    ? [
        ...new Set(
          value
            .toLowerCase()
            .split(/[\s,;]+/)
            .map((entry) => entry.replace(/^@/, ''))
            .filter((entry) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(entry)),
        ),
      ]
    : []

/** The settings in a tenant document (or the settings global), with the defaults for the rest. */
export const readEmployerSignupSettings = (
  tenant: null | Record<string, unknown> | undefined,
): EmployerSignupSettings => {
  const group = (tenant?.[EMPLOYER_SIGNUP_FIELD] ?? {}) as Record<string, unknown>
  const defaults = DEFAULT_EMPLOYER_SIGNUP_SETTINGS

  return {
    allowMembers: group.allowMembers !== false,
    blockDisposableEmails: group.blockDisposableEmails !== false,
    defaultKind: ORGANISATION_KINDS.includes(group.defaultKind as OrganisationKind)
      ? (group.defaultKind as OrganisationKind)
      : defaults.defaultKind,
    duplicateHandling: DUPLICATE_HANDLING_MODES.includes(group.duplicateHandling as DuplicateHandling)
      ? (group.duplicateHandling as DuplicateHandling)
      : defaults.duplicateHandling,
    extraDisposableDomains: parseDomainList(group.extraDisposableDomains),
    inviteDays: days(group.inviteDays, defaults.inviteDays),
    joinRequestDays: days(group.joinRequestDays, defaults.joinRequestDays),
  }
}

/** The group a tenant (or the settings global) gets, shared like `tenantPublicationField`. */
export const tenantEmployerSignupField = (
  condition?: (data: Record<string, unknown>) => boolean,
): Field => ({
  name: EMPLOYER_SIGNUP_FIELD,
  type: 'group',
  admin: {
    ...(condition ? { condition } : {}),
    description:
      'The “Post a job” sign-up: what it asks, how duplicates are handled and who may invite colleagues. Every rule is per site.',
  },
  fields: [
    {
      name: 'defaultKind',
      type: 'select',
      defaultValue: 'employer',
      options: [
        { label: 'Employer', value: 'employer' },
        { label: 'Recruitment agency', value: 'agency' },
      ],
      admin: { description: 'What the sign-up question is set to until the visitor changes it.' },
    },
    {
      name: 'duplicateHandling',
      type: 'select',
      defaultValue: 'flag-and-ask',
      options: DUPLICATE_HANDLING_MODES.map((value) => ({
        label: DUPLICATE_HANDLING_LABELS[value],
        value,
      })),
      admin: {
        description:
          'A name match never blocks a sign-up: the organisation is created and flagged as a possible duplicate.',
      },
    },
    {
      name: 'allowMembers',
      type: 'checkbox',
      defaultValue: true,
      admin: { description: 'Owners can invite colleagues to their organisation by email.' },
    },
    {
      name: 'inviteDays',
      type: 'number',
      defaultValue: DEFAULT_INVITE_DAYS,
      min: 1,
      max: MAX_REQUEST_DAYS,
      admin: { description: 'Days an invite link works.', step: 1 },
    },
    {
      name: 'joinRequestDays',
      type: 'number',
      defaultValue: DEFAULT_JOIN_REQUEST_DAYS,
      min: 1,
      max: MAX_REQUEST_DAYS,
      admin: { description: 'Days the existing owner has to answer a join request.', step: 1 },
    },
    {
      name: 'blockDisposableEmails',
      type: 'checkbox',
      defaultValue: true,
      admin: { description: 'Refuse sign-ups from throwaway email domains.' },
    },
    {
      name: 'extraDisposableDomains',
      type: 'textarea',
      admin: {
        description: 'More domains to refuse, one per line (for example mailinator.com).',
      },
    },
  ],
})
