import type { Field } from 'payload'

/**
 * A tenant's listing rules (S-016): a `jobListing` group on the tenants collection (or the
 * single-tenant settings global). The one rule so far is the old site's: volunteer jobs have
 * their own listing and stay off the main one.
 */

export type TenantJobListingSource = {
  jobListing?: null | { typesListedSeparately?: boolean | null }
}

export type JobListingSettings = {
  /** Jobs of a volunteer type are left off the main listing and search; their type page lists them. */
  typesListedSeparately: boolean
}

export const DEFAULT_JOB_LISTING_SETTINGS: JobListingSettings = { typesListedSeparately: true }

/** Only an explicit `false` switches the rule off; unset, null or no tenant keeps the default. */
export const tenantJobListingSettings = (tenant: null | TenantJobListingSource | undefined): JobListingSettings => ({
  typesListedSeparately: tenant?.jobListing?.typesListedSeparately !== false,
})

export const tenantJobListingField = (condition?: (data: Record<string, unknown>) => boolean): Field => ({
  name: 'jobListing',
  type: 'group',
  admin: {
    ...(condition ? { condition } : {}),
    description: 'How the public job listing treats jobs. Every rule is per site.',
  },
  fields: [
    {
      name: 'typesListedSeparately',
      type: 'checkbox',
      defaultValue: true,
      label: 'List volunteer jobs separately',
      admin: {
        description:
          'On by default: jobs of a volunteer type stay off the main listing and search, and appear on their own type page or with the “include voluntary jobs” filter. Turn off to list them with every other job.',
      },
    },
  ],
})
