import { describe, expect, it } from 'vitest'

import { validateSlugUnchanged } from './Tenants'

describe('a tenant slug is fixed once saved @S-240', () => {
  it('refuses a rename, which would leave the site reading the old cache scope', () => {
    expect(validateSlugUnchanged('renamed', { operation: 'update', originalDoc: { slug: 'vwok' } })).toMatch(/cannot change/)
  })

  it('allows a new tenant, and a save that keeps the slug', () => {
    expect(validateSlugUnchanged('vwok', { operation: 'create' })).toBe(true)
    expect(validateSlugUnchanged('vwok', { operation: 'update', originalDoc: { slug: 'vwok' } })).toBe(true)
  })

  it('still checks the shape', () => {
    expect(validateSlugUnchanged('Bad Slug', { operation: 'create' })).not.toBe(true)
  })
})
