import { describe, expect, it } from 'vitest'

import { DEFAULT_JOB_LISTING_SETTINGS, tenantJobListingField, tenantJobListingSettings } from './job-listing-settings'
import { PUBLIC_TENANT_SETTINGS_FIELDS, publicTenantSettings } from './tenant-settings'

describe('job listing tenant settings @S-016', () => {
  it('lists volunteer jobs apart unless the site says otherwise', () => {
    expect(tenantJobListingSettings(null)).toEqual(DEFAULT_JOB_LISTING_SETTINGS)
    expect(tenantJobListingSettings({})).toEqual({ typesListedSeparately: true })
    expect(tenantJobListingSettings({ jobListing: { typesListedSeparately: null } })).toEqual({ typesListedSeparately: true })
    expect(tenantJobListingSettings({ jobListing: { typesListedSeparately: false } })).toEqual({ typesListedSeparately: false })
  })

  it('is a group with one checkbox, on by default', () => {
    const field = tenantJobListingField() as { fields: { defaultValue?: boolean; name: string; type: string }[]; name: string }

    expect(field.name).toBe('jobListing')
    expect(field.fields.map((entry) => [entry.name, entry.type, entry.defaultValue])).toEqual([['typesListedSeparately', 'checkbox', true]])
  })

  it('is shared with the site as one boolean and nothing else of the group', () => {
    expect(PUBLIC_TENANT_SETTINGS_FIELDS).toContain('jobListing')
    const base = { name: 'Site', slug: 'site' }

    expect(publicTenantSettings({ ...base, id: 1 })?.jobListing).toEqual({ typesListedSeparately: true })
    expect(publicTenantSettings({ ...base, id: 1, jobListing: { extra: 'x', typesListedSeparately: false } })?.jobListing).toEqual({
      typesListedSeparately: false,
    })
  })
})
