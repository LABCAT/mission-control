import { describe, expect, it } from 'vitest'

import { DEFAULT_JOB_FORM_SETTINGS, tenantJobFormField, tenantJobFormSettings } from './job-form-settings'
import { publicTenantSettings } from './tenant-settings'

describe('job form tenant settings @S-028', () => {
  it('requires a category and lets it change after posting unless the site says otherwise', () => {
    expect(tenantJobFormSettings(null)).toEqual(DEFAULT_JOB_FORM_SETTINGS)
    expect(tenantJobFormSettings({})).toEqual({ categoryEditable: true, requireCategory: true })
    expect(tenantJobFormSettings({ jobForm: { categoryEditable: null, requireCategory: null } })).toEqual(DEFAULT_JOB_FORM_SETTINGS)
    expect(tenantJobFormSettings({ jobForm: { categoryEditable: false } })).toEqual({ categoryEditable: false, requireCategory: true })
    expect(tenantJobFormSettings({ jobForm: { requireCategory: false } })).toEqual({ categoryEditable: true, requireCategory: false })
  })

  it('is a group of two checkboxes, both on by default', () => {
    const field = tenantJobFormField() as { fields: { defaultValue?: boolean; name: string; type: string }[]; name: string }

    expect(field.name).toBe('jobForm')
    expect(field.fields.map((entry) => [entry.name, entry.type, entry.defaultValue])).toEqual([
      ['requireCategory', 'checkbox', true],
      ['categoryEditable', 'checkbox', true],
    ])
  })

  it('is shared with the site as two booleans and nothing else of the group', () => {
    const base = { id: 1, name: 'Vanuatu Wok', slug: 'vwok' }

    expect(publicTenantSettings({ ...base, jobForm: { categoryEditable: false, requireCategory: true, secret: 'x' } })?.jobForm).toEqual({ categoryEditable: false, requireCategory: true })
    expect(publicTenantSettings(base)?.jobForm).toEqual({ categoryEditable: true, requireCategory: true })
  })
})
