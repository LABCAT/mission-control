import { describe, expect, it } from 'vitest'

import { MysqlReader } from '../mysql-reader'
import { runImport } from '../run-import'
import { createFakePayload } from '../test-utils'
import { createFixtureConnection } from '../test/fixtures'
import {
  alertDedupeKey,
  alertsImporters,
  cleanKeywords,
  parseLegacyList,
  parseStarredJobs,
  termResolver,
} from './alerts'
import type { ImportPlan } from './users'

// Made-up data: every address is on example.com.
const TENANT = 1
const NOW = new Date('2026-12-01T00:00:00Z')

const php = (items: (number | string)[]) =>
  `a:${items.length}:{${items.map((item, i) => `i:${i};${typeof item === 'number' ? `i:${item};` : `s:${item.length}:"${item}";`}`).join('')}}`
const um = (id: number, user: number, key: string, value: string) => ({ meta_key: key, meta_value: value, umeta_id: id, user_id: user })

const tables = {
  wp_posts: [
    { ID: 1001, post_status: 'publish', post_type: 'job_listing' },
    { ID: 1002, post_status: 'expired', post_type: 'job_listing' },
    { ID: 1003, post_status: 'draft', post_type: 'job_listing' },
    { ID: 1004, post_status: 'publish', post_type: 'job_listing' },
  ],
  wp_usermeta: [
    // 7: migrated, full filters. 8: not migrated (no recent activity), keywords only.
    um(1, 7, 'jr_alert_status', 'active'),
    um(2, 7, 'jr_alert_keywords', '  Front   Desk '),
    um(3, 7, 'jr_alert_job_cat', php(['hospitality-tourism'])),
    um(4, 7, 'jr_alert_job_type', php(['21'])),
    um(5, 7, 'jr_alert_locations', php(['Efate'])),
    um(6, 8, 'jr_alert_status', 'active'),
    um(7, 8, 'jr_alert_keywords', 'driver'),
    // 9 unsubscribed; 10 active but the same address and search as 8; 11 has a bad address.
    um(8, 9, 'jr_alert_status', 'inactive'),
    um(9, 10, 'jr_alert_status', 'active'),
    um(10, 10, 'jr_alert_keywords', 'DRIVER'),
    um(11, 11, 'jr_alert_status', 'active'),
    // 12 filters on a category that does not exist here.
    um(12, 12, 'jr_alert_status', 'active'),
    um(13, 12, 'jr_alert_job_cat', php(['no-such-category'])),
    // Saved jobs: 7 has 1001, 1002 (expired, imported), 1003 (draft, not imported) and a bad id.
    um(14, 7, '_starred_jobs', php([1001, '1002', 1003, 'x'])),
    um(15, 8, '_starred_jobs', php([1001])),
    um(16, 99, '_starred_jobs', php([1001])),
    // Never read.
    um(17, 7, '_viewed_jobs', php([1004])),
  ],
  wp_users: [
    { ID: 7, user_email: 'Seven@Example.com' },
    { ID: 8, user_email: 'eight@example.com' },
    { ID: 9, user_email: 'nine@example.com' },
    { ID: 10, user_email: 'eight@example.com' },
    { ID: 11, user_email: 'not-an-address' },
    { ID: 12, user_email: 'twelve@example.com' },
  ],
}

const plan = {
  groups: [],
  organisationOf: new Map(),
  report: {},
  users: new Map([[7, { facts: {}, reasons: ['login'], role: 'seeker' }]]),
} as unknown as ImportPlan

const seed = () => ({
  'alert-subscriptions': [],
  'job-categories': [{ id: 31, legacyId: 11, name: 'Hospitality & Tourism', slug: 'hospitality-tourism', tenant: TENANT }],
  'job-types': [{ id: 41, legacyId: 21, name: 'Full-Time', slug: 'full-time', tenant: TENANT }],
  jobs: [
    { id: 501, legacyId: 1001, tenant: TENANT },
    { id: 502, legacyId: 1002, tenant: TENANT },
  ],
  locations: [{ id: 51, name: 'Efate', slug: 'efate', tenant: TENANT }],
  'saved-jobs': [],
  users: [{ id: 601, legacyId: 7, tenants: [{ role: 'seeker', tenant: TENANT }] }],
})

// Stands in for an importer that has already run: saved jobs only need it to be ordered first.
const stub = (name: string) => ({ collection: name, dependsOn: [], map: () => null, name, read: () => [] })

const run = async (names: ('alerts' | 'savedJobs')[], options: { dryRun?: boolean; store?: ReturnType<typeof seed>; unresolved?: 'drop' | 'fail' } = {}) => {
  const fake = createFakePayload(((options.store ?? seed()) as unknown) as never)
  const importers = alertsImporters({ now: () => NOW, planProvider: async () => plan, unresolvedFilters: options.unresolved })
  const summary = await runImport({
    dryRun: options.dryRun,
    importers: [...names.map((name) => importers[name]), ...(names.includes('savedJobs') ? [stub('users'), stub('jobs')] : [])] as never,
    payload: fake.payload,
    reader: new MysqlReader({ connect: async () => createFixtureConnection(tables as never) }),
    tenant: TENANT,
  })
  return { fake, summary }
}

describe('legacy list parsing', () => {
  it('reads serialized arrays, JSON and comma lists, dropping blanks and duplicates', () => {
    expect(parseLegacyList(php(['a', 'b', 'a']))).toEqual(['a', 'b'])
    expect(parseLegacyList(php([5, 6]))).toEqual(['5', '6'])
    expect(parseLegacyList('["x"," y ",""]')).toEqual(['x', 'y'])
    expect(parseLegacyList('a, b,,a\nc')).toEqual(['a', 'b', 'c'])
    expect(parseLegacyList('')).toEqual([])
    expect(parseLegacyList(undefined)).toEqual([])
  })

  it('keeps whole positive job ids from every starred row', () => {
    expect(parseStarredJobs([php([3, '2', 'x', -1, 0, 2.5 as never]), '9,3'])).toEqual([2, 3, 9])
  })

  it('tidies keywords', () => {
    expect(cleanKeywords('  a   b ')).toBe('a b')
    expect(cleanKeywords('   ')).toBeNull()
    expect(cleanKeywords('x'.repeat(300))).toHaveLength(200)
  })

  it('resolves terms by legacy id, slug or name', () => {
    const resolve = termResolver([{ id: 1, legacyId: 11, name: 'Hospitality & Tourism', slug: 'hospitality-tourism' }])
    expect(resolve('11')?.id).toBe(1)
    expect(resolve('hospitality-tourism')?.id).toBe(1)
    expect(resolve('Hospitality &amp; Tourism')?.id).toBe(1)
    expect(resolve('nothing')).toBeUndefined()
  })

  it('treats the same address and search as one alert however it was typed', () => {
    const base = { categories: [2, 1], keywords: 'Driver', locations: [], types: [] }
    expect(alertDedupeKey('a@example.com', base)).toBe(alertDedupeKey('a@example.com', { ...base, categories: ['1', '2'], keywords: 'driver' }))
    expect(alertDedupeKey('a@example.com', base)).not.toBe(alertDedupeKey('a@example.com', { ...base, keywords: null }))
  })

  it('never lets two different searches share a key, whatever characters the keywords hold', () => {
    const none = { categories: [], locations: [], types: [] }
    // Joined with `|`, both of these would read `a@example.com|x|1||`.
    expect(alertDedupeKey('a@example.com', { ...none, categories: [1], keywords: 'x' })).not.toBe(
      alertDedupeKey('a@example.com', { ...none, keywords: 'x|1' }),
    )
    expect(alertDedupeKey('a@example.com', { ...none, keywords: 'x|' , types: [2]})).not.toBe(
      alertDedupeKey('a@example.com', { ...none, keywords: 'x', locations: ['|2'] }),
    )
  })
})

describe('alerts importer', () => {
  it('imports every active subscriber as one confirmed, daily, email-only alert with its filters @S-091 @S-133', async () => {
    const { fake, summary } = await run(['alerts'])
    expect(summary.errors.map((error) => error.message)).toEqual([
      expect.stringContaining('Alert of legacy user 12: none of the categories filter values'),
    ])
    const docs = fake.store['alert-subscriptions']!
    expect(docs.map((doc) => doc.legacyId)).toEqual([7, 8])

    expect(docs[0]).toMatchObject({
      active: true,
      categories: [31],
      confirmed: true,
      email: 'seven@example.com',
      frequency: 'daily',
      keywords: 'Front Desk',
      lastSentAt: NOW.toISOString(),
      locations: [51],
      tenant: TENANT,
      types: [41],
    })
    // Email-only, even for a migrated user; a user who was not migrated still gets an alert.
    expect(docs[0]).not.toHaveProperty('user')
    expect(docs[1]).toMatchObject({ categories: [], confirmed: true, email: 'eight@example.com', keywords: 'driver' })
  })

  it('merges the same address and filters, and skips unsubscribed users and bad addresses @S-091', async () => {
    const { summary } = await run(['alerts'])
    expect(summary.importers.alerts!.skipReasons).toEqual({ 'duplicate-alert': 1, 'no-email': 1 })
    expect(summary.importers.alerts!.report).toMatchObject({
      'active subscribers read': 5,
      'alerts daily': 2,
      'alerts of migrated users': 1,
      'alerts of users not migrated': 1,
      'alerts to import': 2,
    })
  })

  it('can import an alert without a filter that matches nothing, when asked @S-091', async () => {
    const { fake, summary } = await run(['alerts'], { unresolved: 'drop' })
    expect(summary.errors).toEqual([])
    expect(fake.store['alert-subscriptions']!.find((doc) => doc.legacyId === 12)).toMatchObject({ categories: [], email: 'twelve@example.com' })
  })

  it('is idempotent and leaves what the subscriber changed alone @S-091', async () => {
    const first = await run(['alerts'])
    const store = first.fake.store as unknown as ReturnType<typeof seed>
    const mine = store['alert-subscriptions'].find((doc: any) => doc.legacyId === 7) as any
    Object.assign(mine, { active: false, keywords: 'changed' })

    const second = await run(['alerts'], { store })
    expect(second.summary.importers.alerts).toMatchObject({ created: 0, updated: 2 })
    expect(store['alert-subscriptions']).toHaveLength(2)
    expect(mine).toMatchObject({ active: false, keywords: 'changed' })
  })

  it('writes nothing in a dry run and counts what a real run would do @S-091', async () => {
    const { fake, summary } = await run(['alerts'], { dryRun: true })
    expect(fake.store['alert-subscriptions']).toEqual([])
    expect(summary.importers.alerts).toMatchObject({ created: 2, failed: 1, skipped: 2 })
  })
})

describe('saved jobs importer', () => {
  it('imports saved jobs of migrated users for imported jobs only @S-390', async () => {
    const { fake, summary } = await run(['savedJobs'])
    expect(summary.errors).toEqual([])
    expect(fake.store['saved-jobs']!.map((doc) => [doc.user, doc.job, doc.legacyRef])).toEqual([
      [601, 501, 'wp-starred:7:1001'],
      [601, 502, 'wp-starred:7:1002'],
    ])
    expect(summary.importers['saved-jobs']!.skipReasons).toEqual({ 'job-not-imported': 1, 'user-not-migrated': 2 })
  })

  it('is idempotent by legacyRef @S-390', async () => {
    const first = await run(['savedJobs'])
    const store = first.fake.store as unknown as ReturnType<typeof seed>
    const second = await run(['savedJobs'], { store })
    expect(second.summary.importers['saved-jobs']).toMatchObject({ created: 0 })
    expect(store['saved-jobs']).toHaveLength(2)
  })

  it('counts the same in a dry run, from the plan and the legacy job list @S-390', async () => {
    const store = { ...seed(), jobs: [], users: [] }
    const { fake, summary } = await run(['savedJobs'], { dryRun: true, store })
    expect(fake.store['saved-jobs']).toEqual([])
    expect(summary.importers['saved-jobs']).toMatchObject({ created: 2, skipped: 3 })
  })
})
