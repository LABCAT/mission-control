import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { alertsImporters } from '../importers/alerts'
import { MysqlReader } from '../mysql-reader'
import { createFakePayload, rowsImporter } from '../test-utils'
import { createFixtureConnection } from '../test/fixtures'
import type { ImportPlan } from '../importers/users'
import type { Importer } from '../types'
import { parseVerifyArgs, runVerifyCli, selectVerifyImporters, writeReports } from './cli'
import { evaluateEntity, formatEntityMarkdown, formatSummaryMarkdown, probeLegacyMeta, verifyImport } from './verify'

// Made-up data: every address is on example.com.
const TENANT = 1
const NOW = new Date('2026-12-22T00:00:00Z')
const CONTEXT = { generatedAt: NOW.toISOString(), tenant: 'vwok' }

const um = (id: number, user: number, key: string, value: string) => ({ meta_key: key, meta_value: value, umeta_id: id, user_id: user })
const reader = (tables: Record<string, Record<string, unknown>[]>) => new MysqlReader({ connect: async () => createFixtureConnection(tables as never) })

const alertTables = {
  wp_posts: [
    { ID: 1001, post_status: 'publish', post_type: 'job_listing' },
    { ID: 1002, post_status: 'expired', post_type: 'job_listing' },
  ],
  wp_usermeta: [
    um(1, 7, 'jr_alert_status', 'active'),
    um(2, 7, 'jr_alert_keywords', 'front desk'),
    um(3, 8, 'jr_alert_status', 'active'),
    um(4, 9, 'jr_alert_status', 'inactive'),
    // A real filter key the importer does not know: the guessed name for types is wrong.
    um(5, 7, 'jr_alert_jobtypes', 'a:1:{i:0;s:2:"21";}'),
    um(6, 7, '_starred_jobs', 'a:1:{i:0;i:1001;}'),
    um(7, 8, '_starred_jobs', 'a:2:{i:0;i:1001;i:1;i:1002;}'),
    um(8, 7, 'unrelated', 'x'),
  ],
  wp_users: [
    { ID: 7, user_email: 'seven@example.com' },
    { ID: 8, user_email: 'eight@example.com' },
    { ID: 9, user_email: 'nine@example.com' },
  ],
}

const plan = {
  groups: [],
  organisationOf: new Map(),
  report: {},
  users: new Map([
    [7, { facts: {}, reasons: ['login'], role: 'seeker' }],
    [8, { facts: {}, reasons: ['login'], role: 'seeker' }],
  ]),
} as unknown as ImportPlan

// Stands in for an importer that has already run: saved jobs only need it to be ordered first.
const stub = (name: string): Importer => ({ collection: name, dependsOn: [], map: () => null, name, read: () => [] })

const alertImporters = (): Importer[] => {
  const { alerts, savedJobs } = alertsImporters({ now: () => NOW, planProvider: async () => plan })
  return [alerts, savedJobs, stub('users'), stub('jobs')] as never
}

describe('evaluateEntity @S-134', () => {
  const importer = { collection: 'widgets', name: 'widgets' }

  it('passes when every legacy row is imported or skipped @S-397', () => {
    const entity = evaluateEntity({ actual: 8, errors: [], importer, result: { created: 0, failed: 0, skipped: 2, skipReasons: { 'no-title': 2 }, updated: 8 } })
    expect(entity).toMatchObject({ actual: 8, difference: 2, extra: 0, legacy: 10, pending: 0, present: 8, skipped: 2, status: 'ok' })
  })

  it('fails when legacy and new differ by more than the skipped total, and when the new side has more @S-397', () => {
    const short = evaluateEntity({ actual: 5, errors: [], importer, result: { created: 0, failed: 0, skipped: 1, updated: 9 } })
    expect(short.status).toBe('fail')
    expect(short.notes.join(' ')).toContain('differ by 5, more than the 1 skipped')
    const over = evaluateEntity({ actual: 15, errors: [], importer, result: { created: 0, failed: 0, skipped: 1, updated: 10 } })
    expect(over.status).toBe('fail')
    expect(over.extra).toBe(5)
  })

  it('fails on rows still to create, failed rows and an aborted read, even inside the skipped total @S-397', () => {
    expect(evaluateEntity({ actual: 9, errors: [], importer, result: { created: 1, failed: 0, skipped: 5, updated: 9 } }).status).toBe('fail')
    expect(evaluateEntity({ actual: 9, errors: [], importer, result: { created: 0, failed: 1, skipped: 5, updated: 9 } }).status).toBe('fail')
    const aborted = evaluateEntity({ errors: [], importer, result: { aborted: 'read failed: boom', created: 0, failed: 0, skipped: 0, updated: 0 } })
    expect(aborted.status).toBe('fail')
    expect(aborted.notes[0]).toContain('Not verified')
  })

  it('warns, without failing, about documents whose legacy row was not read @S-397', () => {
    const entity = evaluateEntity({ actual: 11, errors: [], importer, result: { created: 0, failed: 0, skipped: 2, updated: 10 } })
    expect(entity).toMatchObject({ extra: 1, status: 'warn' })
  })

  it('counts an already-imported ledger row as present, not as skipped @S-397', () => {
    const entity = evaluateEntity({
      actual: 3,
      errors: [],
      importer: { collection: 'ledger', matchBy: { field: 'legacyRef' }, name: 'ledger' },
      result: { created: 0, failed: 0, skipped: 4, skipReasons: { 'already-imported': 3, 'empty-pack': 1 }, updated: 0 },
    })
    expect(entity).toMatchObject({ legacy: 4, present: 3, skipped: 1, status: 'ok' })
    expect(entity.skipReasons).toEqual({ 'empty-pack': 1 })
  })

  it('treats the locations audit as a list of gaps, with no count to compare @S-397', () => {
    const audit = { collection: 'locations', name: 'locations' }
    expect(evaluateEntity({ errors: [], importer: audit, result: { created: 0, failed: 0, skipped: 4, updated: 0 } })).toMatchObject({ kind: 'audit', status: 'ok' })
    expect(evaluateEntity({ errors: [], importer: audit, result: { created: 0, failed: 2, skipped: 4, updated: 0 } }).status).toBe('fail')
  })
})

describe('verifyImport @S-134', () => {
  const rows = [{ id: 1 }, { id: 2 }, { id: 3 }]
  const importerOf = (): Importer => rowsImporter('widgets', rows, { map: (row: any) => (row.id === 3 ? { skip: 'draft' } : { data: {}, legacyId: row.id }) })

  it('matches a finished import: counts agree, the skip is explained, nothing is written @S-397', async () => {
    const fake = createFakePayload({ widgets: [{ id: 1, legacyId: 1, tenant: TENANT }, { id: 2, legacyId: 2, tenant: TENANT }] })
    const report = await verifyImport({ importers: [importerOf()], now: () => NOW, payload: fake.payload, reader: reader({}), tenant: TENANT, tenantSlug: 'vwok' })
    expect(report.status).toBe('ok')
    expect(report.entities[0]).toMatchObject({ actual: 2, difference: 1, legacy: 3, skipped: 1, skipReasons: { draft: 1 } })
    expect(fake.writes).toEqual([])
  })

  it('fails an import that is half done, and only counts this tenant @S-397', async () => {
    const fake = createFakePayload({ widgets: [{ id: 1, legacyId: 1, tenant: TENANT }, { id: 9, legacyId: 2, tenant: 2 }] })
    const report = await verifyImport({ importers: [importerOf()], payload: fake.payload, reader: reader({}), tenant: TENANT })
    expect(report.status).toBe('fail')
    expect(report.entities[0]).toMatchObject({ actual: 1, pending: 1, present: 1 })
    expect(fake.writes).toEqual([])
  })

  it('counts a ledger importer by its match field and a user importer by its tenant path @S-397', async () => {
    const fake = createFakePayload({
      ledger: [{ id: 1, legacyRef: 'a', tenant: TENANT }, { id: 2, tenant: TENANT }],
      users: [{ id: 1, legacyId: 5, tenants: [{ tenant: TENANT }] }, { id: 2, legacyId: 6, tenants: [{ tenant: 2 }] }],
    })
    const ledger = rowsImporter('ledger', [], { collection: 'ledger', matchBy: { field: 'legacyRef' } })
    const users = rowsImporter('users', [], { tenantScope: { path: 'tenants.tenant', set: false } })
    const report = await verifyImport({ importers: [ledger, users], payload: fake.payload, reader: reader({}), tenant: TENANT })
    expect(Object.fromEntries(report.entities.map((entity) => [entity.name, entity.actual]))).toEqual({ ledger: 1, users: 1 })
  })

  it('judges importers that share a collection together, not one against the other\'s documents @S-397', async () => {
    const fake = createFakePayload({
      orgs: [{ id: 1, legacyId: 1, tenant: TENANT }, { id: 2, legacyId: 2, tenant: TENANT }, { id: 3, legacyId: 900, tenant: TENANT }],
    })
    const first = rowsImporter('organisations', [{ id: 1 }, { id: 2 }], { collection: 'orgs' })
    const second = rowsImporter('job-organisations', [{ id: 900 }], { collection: 'orgs', dependsOn: ['organisations'] })
    const report = await verifyImport({ importers: [first, second], payload: fake.payload, reader: reader({}), tenant: TENANT })
    expect(report.status).toBe('ok')
    expect(report.entities.map((entity) => [entity.name, entity.actual, entity.status])).toEqual([['organisations', 2, 'ok'], ['job-organisations', 1, 'ok']])
    expect(report.entities[0]!.notes.join(' ')).toContain('Shares the `orgs` collection with organisations, job-organisations')

    // A document nobody read is caught on the shared count, and a missing one is a failure.
    const stale = createFakePayload({ orgs: [{ id: 1, legacyId: 1, tenant: TENANT }, { id: 2, legacyId: 2, tenant: TENANT }, { id: 3, legacyId: 900, tenant: TENANT }, { id: 4, legacyId: 77, tenant: TENANT }] })
    expect((await verifyImport({ importers: [first, second], payload: stale.payload, reader: reader({}), tenant: TENANT })).status).toBe('fail')
    const short = createFakePayload({ orgs: [{ id: 1, legacyId: 1, tenant: TENANT }] })
    expect((await verifyImport({ importers: [first, second], payload: short.payload, reader: reader({}), tenant: TENANT })).status).toBe('fail')
  })

  it('checks stated legacy figures against the source counts @S-397', async () => {
    const fake = createFakePayload({ 'alert-subscriptions': [], 'saved-jobs': [], users: [], jobs: [] })
    const run = (expectation: Record<string, number>) =>
      verifyImport({ expect: expectation, importers: alertImporters(), payload: fake.payload, reader: reader(alertTables), tenant: TENANT })

    const good = await run({ alerts: 2, 'saved-job-users': 2 })
    expect(good.expectations).toEqual([
      expect.objectContaining({ actual: 2, expected: 2, status: 'ok' }),
      expect.objectContaining({ actual: 2, expected: 2, status: 'ok' }),
    ])
    const bad = await run({ alerts: 248 })
    expect(bad.expectations[0]).toMatchObject({ actual: 2, expected: 248, status: 'fail' })
    expect(bad.status).toBe('fail')
    // A read that aborts leaves the figure unverified: a failure in the report, not an exception.
    const broken = alertImporters().map((importer) => (importer.name === 'alerts' ? { ...importer, read: () => { throw new Error('boom') } } : importer))
    const aborted = await verifyImport({ expect: { alerts: 2 }, importers: broken, payload: fake.payload, reader: reader(alertTables), tenant: TENANT })
    expect(aborted.expectations[0]).toMatchObject({ actual: undefined, expected: 2, status: 'fail' })
    expect(aborted.status).toBe('fail')
    expect(formatSummaryMarkdown(aborted)).toContain('not read (the importer aborted)')
    await expect(run({ nonsense: 1 })).rejects.toThrow('Unknown expectation')
    await expect(verifyImport({ expect: { alerts: 1 }, importers: [importerOf()], payload: fake.payload, reader: reader({}), tenant: TENANT })).rejects.toThrow('needs the alerts importer')
  })
})

describe('probeLegacyMeta', () => {
  it('finds the keys that exist, names the ones that do not, and lists the other jr_alert keys @S-397', async () => {
    const meta = await probeLegacyMeta(reader(alertTables))
    const byKey = Object.fromEntries(meta.keys.map((entry) => [entry.key, entry]))
    expect(byKey.jr_alert_status).toMatchObject({ status: 'ok', users: 3 })
    expect(byKey.jr_alert_keywords).toMatchObject({ status: 'ok', users: 1 })
    expect(byKey.jr_alert_job_type).toMatchObject({ status: 'warn', users: 0 })
    expect(byKey._starred_jobs).toMatchObject({ status: 'ok', users: 2 })
    expect(meta.otherAlertKeys).toEqual([{ key: 'jr_alert_jobtypes', users: 1 }])
    expect(meta.statusValues).toEqual({ active: 2, inactive: 1 })
    expect(meta.notes.join(' ')).toContain('`jr_alert_jobtypes`')
  })

  it('fails when the status key or the saved jobs key is missing, and reports it @S-397', async () => {
    const meta = await probeLegacyMeta(reader({ wp_usermeta: [um(1, 7, 'jr_alert_keywords', 'x')] }))
    expect(meta.keys.filter((entry) => entry.status === 'fail').map((entry) => entry.key)).toEqual(['jr_alert_status', '_starred_jobs'])
    expect(meta.notes.join(' ')).toContain('no alert would be imported')
  })

  it('buckets unexpected status values so none reaches the report @S-397', async () => {
    const meta = await probeLegacyMeta(
      reader({ wp_usermeta: [um(1, 7, 'jr_alert_status', 'active'), um(2, 8, 'jr_alert_status', 'Jane Citizen jane@example.com'), um(3, 9, 'jr_alert_status', 'other thing')] }),
    )
    expect(meta.statusValues).toEqual({ '(other)': 2, active: 1 })
    expect(JSON.stringify(meta)).not.toContain('Jane')
  })

  it('reads a key list and values without keeping any value in the report @S-397', async () => {
    const meta = await probeLegacyMeta(reader(alertTables))
    expect(JSON.stringify(meta)).not.toContain('front desk')
    expect(JSON.stringify(meta)).not.toContain('example.com')
  })
})

describe('markdown', () => {
  it('lists failed rows by legacy id and never prints an error message @S-397', () => {
    const entity = evaluateEntity({
      errors: [
        { importer: 'orders', legacyId: 12, message: 'Order total "SECRET-AMOUNT" is not a number' },
        { importer: 'orders', message: 'read failed: SECRET-HOST' },
      ],
      importer: { collection: 'orders', name: 'orders' },
      result: { created: 0, failed: 1, skipped: 0, updated: 0 },
    })
    const text = formatEntityMarkdown(entity, CONTEXT)
    expect(text).toContain('Legacy ids: 12')
    expect(text).toContain('1 error(s) not tied to a row')
    expect(text).not.toContain('SECRET')
  })

  it('writes one report per entity and a summary, with counts and no personal data @S-397', async () => {
    const fake = createFakePayload({ 'alert-subscriptions': [], 'saved-jobs': [], users: [], jobs: [] })
    const report = await verifyImport({ importers: alertImporters(), now: () => NOW, payload: fake.payload, reader: reader(alertTables), tenant: TENANT, tenantSlug: 'vwok' })
    const summary = formatSummaryMarkdown(report)
    expect(summary).toContain('# Import verification summary (FAIL)')
    expect(summary).toContain('| alerts | 2 | 0 | 0 | 2 | 0 | 2 | FAIL |')
    expect(summary).toContain('Legacy alert meta keys: 3 not found')

    const alerts = formatEntityMarkdown(report.entities.find((entity) => entity.name === 'alerts')!, CONTEXT)
    expect(alerts).toContain('# Import verification: alerts (FAIL)')
    expect(alerts).toContain('2 legacy row(s) are not in the new database yet')
    expect(alerts).toContain('active subscribers read | 2')
    expect(`${summary}${alerts}`).not.toContain('example.com')

    const dir = await mkdtemp(join(tmpdir(), 'wp-verify-'))
    try {
      const files = await writeReports(report, dir)
      expect((await readdir(dir)).sort()).toEqual(['alerts.md', 'jobs.md', 'legacy-meta-keys.md', 'saved-jobs.md', 'summary.md', 'users.md'])
      expect(files).toHaveLength(6)
      expect(await readFile(join(dir, 'summary.md'), 'utf8')).toBe(summary)
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  })
})

describe('command line', () => {
  it('parses the options and rejects bad ones @S-397', () => {
    expect(parseVerifyArgs(['--tenant', 'vwok', '--only', 'alerts, jobs', '--expect', 'alerts=248', '--expect=saved-job-users=240', '--out', 'x'])).toEqual({
      expect: { alerts: 248, 'saved-job-users': 240 },
      only: ['alerts', 'jobs'],
      out: 'x',
      tenant: 'vwok',
    })
    expect(parseVerifyArgs(['--tenant', 'vwok'])).toMatchObject({ expect: {}, out: 'wp-verify-report', only: undefined })
    expect(() => parseVerifyArgs([])).toThrow('--tenant')
    expect(() => parseVerifyArgs(['--tenant', 'a', '--expect', 'alerts=many'])).toThrow('whole number')
    expect(() => parseVerifyArgs(['--tenant', 'a', '--expect', 'bogus=1'])).toThrow('Unknown --expect')
    expect(() => parseVerifyArgs(['--tenant', 'a', '--dry-run'])).toThrow('Unknown option')
    expect(() => parseVerifyArgs(['--tenant', 'a', 'alerts'])).toThrow('Unexpected argument')
  })

  it('selects the named importers with their dependencies @S-397', () => {
    const registry = { a: rowsImporter('a', []), b: rowsImporter('b', [], { dependsOn: ['a'] }), c: rowsImporter('c', []) }
    expect(selectVerifyImporters(registry).map((importer) => importer.name)).toEqual(['a', 'b', 'c'])
    expect(selectVerifyImporters(registry, ['b']).map((importer) => importer.name)).toEqual(['b', 'a'])
    expect(() => selectVerifyImporters(registry, ['zzz'])).toThrow('Unknown entity')
  })

  it('exits 0 when the import matches, 1 when it does not, 2 on bad usage @S-397', async () => {
    const tenants = { tenants: [{ id: TENANT, slug: 'vwok' }] }
    const registry = { widgets: rowsImporter('widgets', [{ id: 1 }, { id: 2 }]) }
    const lines: string[] = []
    const run = async (argv: string[], store: Record<string, any[]>) => {
      const fake = createFakePayload({ ...tenants, ...store })
      const written: string[] = []
      const code = await runVerifyCli({
        argv,
        log: (line) => lines.push(line),
        now: () => NOW,
        payload: fake.payload,
        reader: reader({}),
        registry,
        write: async (_report, dir) => (written.push(dir), []),
      })
      return { code, fake, written }
    }

    const done = [{ id: 1, legacyId: 1, tenant: TENANT }, { id: 2, legacyId: 2, tenant: TENANT }]
    const ok = await run(['--tenant', 'vwok', '--out', 'out-dir'], { widgets: done })
    expect(ok).toMatchObject({ code: 0, written: ['out-dir'] })
    expect(ok.fake.writes).toEqual([])
    expect((await run(['--tenant', 'vwok'], { widgets: [done[0]!] })).code).toBe(1)
    expect((await run(['--tenant', 'nowhere'], { widgets: done })).code).toBe(2)
    expect((await run([], { widgets: done })).code).toBe(2)
    // No reader given and no database URL: a clean exit 2, not a rejection.
    const saved = process.env.WP_IMPORT_MYSQL_URL
    delete process.env.WP_IMPORT_MYSQL_URL
    try {
      const fake = createFakePayload({ ...tenants, widgets: done })
      expect(await runVerifyCli({ argv: ['--tenant', 'vwok'], log: (line) => lines.push(line), payload: fake.payload, registry })).toBe(2)
      expect(lines.join('\n')).toContain('WP_IMPORT_MYSQL_URL is not set')
    } finally {
      if (saved !== undefined) process.env.WP_IMPORT_MYSQL_URL = saved
    }
    expect(lines.join('\n')).toContain('Unknown tenant "nowhere"')
    expect(lines.join('\n')).toContain('Usage: pnpm wp-verify')
  })
})
