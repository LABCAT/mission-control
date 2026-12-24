import { describe, expect, it } from 'vitest'

import { assertLocalE2eDatabase } from './e2e-guard'

describe('e2e database guard (PJ-71)', () => {
  it('accepts a local database named _e2e', () => {
    expect(() => assertLocalE2eDatabase('postgres://orbit:orbit@localhost:5432/orbit_e2e', 'seed')).not.toThrow()
    expect(() => assertLocalE2eDatabase('postgres://orbit:orbit@127.0.0.1:8900/mc_e2e', 'seed')).not.toThrow()
  })

  it('refuses a remote host that only mentions localhost elsewhere in the URL', () => {
    expect(() =>
      assertLocalE2eDatabase('postgres://orbit:orbit@db.example/orbit_e2e?application_name=@localhost:5432', 'seed'),
    ).toThrow(/db\.example/)
    expect(() => assertLocalE2eDatabase('postgres://localhost:x@db.example/orbit_e2e', 'seed')).toThrow()
  })

  it('refuses a local database that is not an e2e one, and a bad URL', () => {
    expect(() => assertLocalE2eDatabase('postgres://orbit:orbit@localhost:8900/orbit', 'seed')).toThrow(/_e2e/)
    expect(() => assertLocalE2eDatabase(undefined, 'seed')).toThrow(/valid URL/)
  })
})
