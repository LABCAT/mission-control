import { describe, expect, it } from 'vitest'

import { canOfferMerge, organisationFromPath } from './MergeOrganisationsButton'

describe('organisationFromPath @S-064', () => {
  it('reads the collection and id from the admin edit URL @S-064', () => {
    expect(organisationFromPath('/admin/collections/organisations/12')).toEqual({ id: '12', slug: 'organisations' })
    expect(organisationFromPath('/admin/collections/employers/12/')).toEqual({ id: '12', slug: 'employers' })
  })

  it('returns null where there is nothing to merge @S-064', () => {
    expect(organisationFromPath('/admin/collections/organisations')).toBeNull()
    expect(organisationFromPath('/admin/collections/organisations/create')).toBeNull()
  })
})

describe('canOfferMerge @S-064', () => {
  it('offers the merge until the organisation has been merged away @S-064', () => {
    expect(canOfferMerge({ id: 1 })).toBe(true)
    expect(canOfferMerge({ id: 1, mergedInto: null })).toBe(true)
    expect(canOfferMerge({ id: 1, mergedInto: 2 })).toBe(false)
    expect(canOfferMerge({ id: 1, mergedInto: { id: 2 } })).toBe(false)
    expect(canOfferMerge(null)).toBe(false)
  })
})
