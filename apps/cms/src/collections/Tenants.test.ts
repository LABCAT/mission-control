import { describe, expect, it } from 'vitest'

import { validateSlugUnchanged } from './Tenants'

describe('a tenant slug is fixed once saved @S-240', () => {
  // The options Payload 4 beta passes a field validator: id, operation and req, no originalDoc.
  const update = (_value: string) => ({
    id: 1,
    operation: 'update',
    req: { payload: { findByID: async () => ({ slug: 'vwok' }) } },
  })

  it('refuses a rename, which would leave the site reading the old cache scope', async () => {
    expect(await validateSlugUnchanged('renamed', update('renamed'))).toMatch(/cannot change/)
  })

  it('allows a new tenant, and a save that keeps the slug', async () => {
    expect(await validateSlugUnchanged('vwok', { operation: 'create' })).toBe(true)
    expect(await validateSlugUnchanged('vwok', update('vwok'))).toBe(true)
  })

  it('still checks the shape', async () => {
    expect(await validateSlugUnchanged('Bad Slug', { operation: 'create' })).not.toBe(true)
  })
})
