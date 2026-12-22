import { ALERT_STATUS_META, LEGACY_ALERT_META, STARRED_JOBS_META } from '../importers/alerts'
import type { MysqlReader } from '../mysql-reader'
import { runImport } from '../run-import'
import type { ImportFailure, ImporterResult, ImportPayload, Importer } from '../types'

/**
 * Verification report (PJ-68): legacy counts against the counts now in Payload, per entity.
 *
 * Nothing is written. The legacy side comes from a DRY RUN of the real importers (so the rules
 * that decide what is imported, skipped or failed are the importers' own), the new side from a
 * count of the tenant's documents that carry a legacy key. For every entity:
 *
 * - `legacy`  rows the importer read from the legacy database;
 * - `skipped` rows it deliberately leaves out (with the reasons), `failed` rows it could not map;
 * - `present` rows already in the new database, `pending` rows a real run would still create;
 * - `actual`  documents in the tenant that carry a legacy key, `extra` = actual − present (documents
 *   whose legacy row was not read: removed from the legacy site, or imported under another key).
 *
 * An entity FAILS when its read aborted, a row failed, a row is still pending, or the legacy and new
 * counts differ by more than the skipped total (the PJ-68 rule). `extra` documents are a warning
 * unless they also break that rule. Audit importers (`locations`) write nothing, so they only
 * report what resolved.
 */

export type EntityStatus = 'fail' | 'ok' | 'warn'

export type EntityReport = {
  aborted?: string
  /** Documents in the new database with a legacy key, for this tenant. Absent for an audit. */
  actual?: number
  collection: string
  /** `legacy − actual`. Absent for an audit. */
  difference?: number
  errors: ImportFailure[]
  /** Documents in the new database whose legacy row was not read. */
  extra?: number
  failed: number
  kind: 'audit' | 'import'
  /** Rows read from the legacy database. */
  legacy: number
  name: string
  notes: string[]
  /** Rows a real import would still create. */
  pending: number
  /** Rows already in the new database. */
  present: number
  /** The importer's own extra counts about its source data. */
  report: Record<string, number>
  skipReasons: Record<string, number>
  /** Rows deliberately left out (an already-imported ledger row is not one). */
  skipped: number
  status: EntityStatus
}

export type MetaKeyCheck = {
  /** Distinct users that have the key. */
  users: number
  key: string
  /** What the importer uses the key for. */
  role: string
  status: EntityStatus
}

export type LegacyMetaCheck = {
  keys: MetaKeyCheck[]
  notes: string[]
  /** Other `jr_alert*` keys the legacy database has, with their user counts. */
  otherAlertKeys: { key: string; users: number }[]
  /** Users by value of the alert status key, e.g. `active: 248`. Values are short flags, not personal data. */
  statusValues: Record<string, number>
}

export type Expectation = { actual?: number; expected: number; label: string; status: EntityStatus }

export type VerifyReport = {
  entities: EntityReport[]
  expectations: Expectation[]
  generatedAt: string
  legacyMeta?: LegacyMetaCheck
  status: EntityStatus
  tenant: string
}

/**
 * Named legacy figures an operator can state with `--expect name=N` (PJ-66 notes 248 alerts and
 * 240 users with saved jobs). Each reads one of the importer's own source counts.
 */
export const EXPECTATIONS: Record<string, { importer: string; key: string; label: string }> = {
  alerts: { importer: 'alerts', key: 'active subscribers read', label: 'active alert subscribers (jr_alert_status = active)' },
  'saved-job-users': { importer: 'saved-jobs', key: 'users with saved jobs', label: 'users with saved jobs (_starred_jobs)' },
}

/** Importers that only audit the legacy data against the tenant's own content. */
const AUDIT_ONLY = new Set(['locations'])

const worst = (...statuses: EntityStatus[]): EntityStatus =>
  statuses.includes('fail') ? 'fail' : statuses.includes('warn') ? 'warn' : 'ok'

// ---------------------------------------------------------------------------------------------
// Counting the new side
// ---------------------------------------------------------------------------------------------

/** Documents of the importer's collection that carry its legacy key, in the tenant. */
export const countImported = async (
  payload: ImportPayload,
  importer: Importer,
  tenant: number | string,
  tenantField = 'tenant',
): Promise<number> => {
  const scope = importer.tenantScope?.path ?? tenantField
  const key = importer.matchBy?.field ?? 'legacyId'
  const found = await payload.find({
    collection: importer.collection,
    depth: 0,
    overrideAccess: true,
    pagination: false,
    where: { and: [{ [key]: { exists: true } }, { [scope]: { equals: tenant } }] },
  })
  return found.docs.length
}

// ---------------------------------------------------------------------------------------------
// Judging one entity
// ---------------------------------------------------------------------------------------------

export const evaluateEntity = (args: {
  actual?: number
  errors: ImportFailure[]
  importer: Pick<Importer, 'collection' | 'matchBy' | 'name'>
  result: ImporterResult
}): EntityReport => {
  const { actual, errors, importer, result } = args
  const skipReasons = { ...result.skipReasons }
  // A ledger importer reports a row that is already there as skipped: that is a present row.
  const alreadyImported = importer.matchBy ? (skipReasons['already-imported'] ?? 0) : 0
  delete skipReasons['already-imported']
  const skipped = result.skipped - alreadyImported
  const present = result.updated + alreadyImported
  const legacy = result.created + result.updated + result.skipped + result.failed
  const kind = AUDIT_ONLY.has(importer.name) ? 'audit' : 'import'
  const notes: string[] = []

  const base = {
    aborted: result.aborted,
    collection: importer.collection,
    errors: errors.filter((error) => error.importer === importer.name),
    failed: result.failed,
    kind,
    legacy,
    name: importer.name,
    notes,
    pending: result.created,
    present,
    report: { ...result.report },
    skipReasons,
    skipped,
  } as const

  if (result.aborted) {
    notes.push(`Not verified: ${result.aborted}.`)
    return { ...base, status: 'fail' }
  }

  if (kind === 'audit') {
    // Resolved labels are counted as skipped and unresolved ones as failed: there is nothing to write.
    if (result.failed > 0) notes.push(`${result.failed} legacy value(s) match nothing in the tenant: add them, then run again.`)
    return { ...base, pending: 0, present: 0, status: result.failed > 0 ? 'fail' : 'ok' }
  }

  const count = actual ?? 0
  const difference = legacy - count
  const extra = Math.max(0, count - present)
  let status: EntityStatus = 'ok'
  if (result.failed > 0) {
    status = 'fail'
    notes.push(`${result.failed} row(s) failed to map.`)
  }
  if (result.created > 0) {
    status = 'fail'
    notes.push(`${result.created} legacy row(s) are not in the new database yet: run the import.`)
  }
  if (Math.abs(difference) > skipped) {
    status = 'fail'
    notes.push(`Legacy ${legacy} and new ${count} differ by ${Math.abs(difference)}, more than the ${skipped} skipped.`)
  }
  if (extra > 0) {
    status = worst(status, 'warn')
    notes.push(`${extra} document(s) in the new database have a legacy key that this read did not match (removed from the legacy site, or hand-edited).`)
  }
  if (result.skippedUnidentified) notes.push(`${result.skippedUnidentified} skipped row(s) carry no legacy id.`)

  return { ...base, actual: count, difference, extra, status }
}

/**
 * Importers that write into one collection (`organisations` and `job-organisations`) cannot be
 * counted apart: the documents carry the same legacy key. Their counts are judged together, on
 * the collection's one count, and each entity then shows only what it matched itself.
 */
export const shareCollections = (entities: EntityReport[]): void => {
  const groups = new Map<string, EntityReport[]>()
  for (const entity of entities) {
    if (entity.kind !== 'import' || entity.aborted || entity.actual === undefined) continue
    groups.set(entity.collection, [...(groups.get(entity.collection) ?? []), entity])
  }
  for (const [collection, members] of groups) {
    if (members.length < 2) continue
    const total = members[0]!.actual!
    const sum = (pick: (entity: EntityReport) => number) => members.reduce((all, entity) => all + pick(entity), 0)
    const legacy = sum((entity) => entity.legacy)
    const skipped = sum((entity) => entity.skipped)
    const extra = Math.max(0, total - sum((entity) => entity.present))
    const names = members.map((entity) => entity.name).join(', ')
    for (const entity of members) {
      // Rebuild this member's verdict from its own rows, then add the shared judgement.
      const ownFailure = entity.failed > 0 || entity.pending > 0
      entity.actual = entity.present
      entity.difference = entity.legacy - entity.present
      entity.extra = extra
      entity.notes = entity.notes.filter((note) => !/differ by|have a legacy key that this read did not match/.test(note))
      entity.notes.push(`Shares the \`${collection}\` collection with ${names}: counted together (${legacy} legacy, ${skipped} skipped, ${total} documents).`)
      let status: EntityStatus = ownFailure ? 'fail' : 'ok'
      if (Math.abs(legacy - total) > skipped) {
        status = 'fail'
        entity.notes.push(`Together legacy ${legacy} and new ${total} differ by ${Math.abs(legacy - total)}, more than the ${skipped} skipped.`)
      }
      if (extra > 0) {
        status = worst(status, 'warn')
        entity.notes.push(`${extra} document(s) in \`${collection}\` have a legacy key that this read did not match.`)
      }
      entity.status = status
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Legacy meta keys (unverified guesses from PJ-66)
// ---------------------------------------------------------------------------------------------

const KNOWN_STATUS_VALUES = new Set(['active', 'inactive', 'paused', ''])

const metaUsers = async (reader: MysqlReader, where: string, param: string): Promise<Map<string, Set<number>>> => {
  const keys = new Map<string, Set<number>>()
  for await (const row of reader.rows<Record<string, unknown>>('usermeta', { key: 'umeta_id', params: [param], where })) {
    const key = String(row.meta_key)
    const users = keys.get(key) ?? new Set<number>()
    users.add(Number(row.user_id))
    keys.set(key, users)
  }
  return keys
}

/**
 * Check that the user meta keys the alert importer reads exist in the legacy database. The key
 * names for the filters were guessed in PJ-66 (`LEGACY_ALERT_META`): a key with no users is a
 * warning that names the other `jr_alert*` keys the site has, a missing status key is a failure
 * (no alert would be found). Values of the filter keys are never read into the report.
 */
export const probeLegacyMeta = async (reader: MysqlReader, wanted: Record<string, string> = LEGACY_ALERT_META): Promise<LegacyMetaCheck> => {
  const alertKeys = await metaUsers(reader, 'meta_key LIKE ?', 'jr\\_alert%')
  const starred = await metaUsers(reader, 'meta_key = ?', STARRED_JOBS_META)

  const statusValues: Record<string, number> = {}
  const statusUsers = new Map<number, string>()
  for await (const row of reader.rows<Record<string, unknown>>('usermeta', { key: 'umeta_id', params: [ALERT_STATUS_META], where: 'meta_key = ?' })) {
    statusUsers.set(Number(row.user_id), String(row.meta_value ?? '').trim()) // the last row wins
  }
  // Only the known flags are named; anything else is one bucket, so no stray value reaches a report.
  for (const value of statusUsers.values()) {
    const label = KNOWN_STATUS_VALUES.has(value) ? value || '(empty)' : '(other)'
    statusValues[label] = (statusValues[label] ?? 0) + 1
  }

  const used = new Set<string>([ALERT_STATUS_META, ...Object.values(wanted)])
  const otherAlertKeys = [...alertKeys]
    .filter(([key]) => !used.has(key))
    .map(([key, users]) => ({ key, users: users.size }))
    // oxlint-disable-next-line unicorn/no-array-sort -- a fresh array; `toSorted` is past the lib of `apps/cms`
    .sort((a, b) => a.key.localeCompare(b.key))

  const notes: string[] = []
  const keys: MetaKeyCheck[] = [
    { key: ALERT_STATUS_META, role: 'alert status (`active` = subscribed)', users: (alertKeys.get(ALERT_STATUS_META) ?? new Set()).size },
    ...Object.entries(wanted).map(([field, key]) => ({ key, role: `alert ${field} filter`, users: (alertKeys.get(key) ?? new Set()).size })),
    { key: STARRED_JOBS_META, role: 'saved jobs', users: (starred.get(STARRED_JOBS_META) ?? new Set()).size },
  ].map((entry) => ({
    ...entry,
    status: entry.users > 0 ? 'ok' : entry.key === ALERT_STATUS_META || entry.key === STARRED_JOBS_META ? 'fail' : 'warn',
  }))

  const missing = keys.filter((entry) => entry.users === 0 && entry.status === 'warn')
  if (missing.length > 0 && otherAlertKeys.length > 0) {
    notes.push(
      `${missing.map((entry) => `\`${entry.key}\``).join(', ')} not found, but the site has other jr_alert keys: ` +
        `${otherAlertKeys.map((entry) => `\`${entry.key}\``).join(', ')}. One of them may be the real name: pass it as \`alertMeta\` or fix \`LEGACY_ALERT_META\`.`,
    )
  } else if (missing.length > 0) {
    notes.push(`${missing.map((entry) => `\`${entry.key}\``).join(', ')} not found. If nobody filters on it that is fine; otherwise the key name is wrong.`)
  }
  if (!statusValues.active) notes.push('No user has `jr_alert_status = active`: no alert would be imported.')
  return { keys, notes, otherAlertKeys, statusValues }
}

// ---------------------------------------------------------------------------------------------
// Running the whole verification
// ---------------------------------------------------------------------------------------------

export type VerifyOptions = {
  /** Figures stated by the operator, by `EXPECTATIONS` name. */
  expect?: Record<string, number>
  importers: Importer[]
  /** Clock, for tests. */
  now?: () => Date
  payload: ImportPayload
  /** Also check the legacy alert meta keys. Default true when the alerts importer is in the run. */
  probeMeta?: boolean
  reader: MysqlReader
  tenant: number | string
  tenantField?: string
  tenantSlug?: string
}

export const verifyImport = async (options: VerifyOptions): Promise<VerifyReport> => {
  const { payload, reader, tenant } = options
  // Always a dry run: this tool never writes.
  const summary = await runImport({ dryRun: true, importers: options.importers, payload, reader, tenant, tenantField: options.tenantField })

  const entities: EntityReport[] = []
  for (const name of summary.order) {
    const importer = options.importers.find((candidate) => candidate.name === name)!
    const result = summary.importers[name]!
    let actual: number | undefined
    if (!AUDIT_ONLY.has(name) && !result.aborted) actual = await countImported(payload, importer, tenant, options.tenantField)
    entities.push(evaluateEntity({ actual, errors: summary.errors, importer, result }))
  }
  shareCollections(entities)

  const expectations: Expectation[] = Object.entries(options.expect ?? {}).map(([name, expected]) => {
    const rule = EXPECTATIONS[name]
    if (!rule) throw new Error(`Unknown expectation "${name}". Known: ${Object.keys(EXPECTATIONS).join(', ')}`)
    const found = entities.find((entity) => entity.name === rule.importer)
    if (!found) throw new Error(`--expect ${name} needs the ${rule.importer} importer in this run`)
    // An aborted read has no source counts: the figure is unverified, which fails, and the report is still written.
    const actual = found.report[rule.key]
    return { actual, expected, label: rule.label, status: actual === expected ? 'ok' : 'fail' } satisfies Expectation
  })

  const probe = options.probeMeta ?? entities.some((entity) => entity.name === 'alerts' || entity.name === 'saved-jobs')
  const legacyMeta = probe ? await probeLegacyMeta(reader) : undefined

  const status = worst(
    ...entities.map((entity) => entity.status),
    ...expectations.map((entry) => entry.status),
    ...(legacyMeta?.keys.map((entry) => entry.status) ?? []),
  )
  return {
    entities,
    expectations,
    generatedAt: (options.now ?? (() => new Date()))().toISOString(),
    legacyMeta,
    status,
    tenant: options.tenantSlug ?? String(tenant),
  }
}

// ---------------------------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------------------------

const MARK: Record<EntityStatus, string> = { fail: 'FAIL', ok: 'OK', warn: 'WARN' }

const table = (header: string[], rows: (number | string)[][]): string[] => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${row.join(' | ')} |`),
]

const counts = (title: string, record: Record<string, number>): string[] =>
  Object.keys(record).length === 0
    ? []
    : ['', `## ${title}`, '', ...table(['What', 'Count'], Object.entries(record).map(([key, value]) => [key, value]))]

/** One entity's report. Counts and legacy ids only: no names, emails or values from the legacy data. */
export const formatEntityMarkdown = (entity: EntityReport, context: { generatedAt: string; tenant: string }): string => {
  const lines = [
    `# Import verification: ${entity.name} (${MARK[entity.status]})`,
    '',
    `Tenant \`${context.tenant}\`, collection \`${entity.collection}\`, ${context.generatedAt}. A dry run: nothing was written.`,
    '',
  ]
  if (entity.kind === 'audit') {
    lines.push(
      ...table(
        ['Legacy values read', 'Resolved', 'Unresolved'],
        [[entity.legacy, entity.skipped, entity.failed]],
      ),
    )
  } else {
    lines.push(
      ...table(
        ['Legacy rows', 'Skipped', 'Failed', 'In new database (rows)', 'Still to create', 'New documents', 'Legacy − new', 'Extra'],
        [[entity.legacy, entity.skipped, entity.failed, entity.present, entity.pending, entity.actual ?? 0, entity.difference ?? 0, entity.extra ?? 0]],
      ),
    )
  }
  if (entity.notes.length) lines.push('', ...entity.notes.map((note) => `- ${note}`))
  lines.push(...counts('Skipped, by reason', entity.skipReasons), ...counts('Source counts', entity.report))
  if (entity.errors.length) {
    // Importer messages can quote a legacy value, so only the legacy ids are listed. The messages
    // are in `pnpm wp-import <entity> --dry-run`, on the operator's own terminal.
    const ids = entity.errors.flatMap((error) => (error.legacyId === undefined ? [] : [error.legacyId]))
    lines.push('', `## Errors (${entity.errors.length})`, '')
    if (ids.length) lines.push(`Legacy ids: ${ids.slice(0, 50).join(', ')}${ids.length > 50 ? `, …and ${ids.length - 50} more` : ''}`)
    const withoutId = entity.errors.length - ids.length
    if (withoutId) lines.push(`${withoutId} error(s) not tied to a row (a read or dependency failure).`)
    lines.push('', `Error messages are left out of this report because they can quote legacy values. Run \`pnpm wp-import ${entity.name} --tenant ${context.tenant} --dry-run\` to read them.`)
  }
  return `${lines.join('\n')}\n`
}

export const formatMetaMarkdown = (meta: LegacyMetaCheck, context: { generatedAt: string; tenant: string }): string => {
  const lines = [
    `# Legacy alert meta keys (${MARK[worst(...meta.keys.map((entry) => entry.status))]})`,
    '',
    `Tenant \`${context.tenant}\`, ${context.generatedAt}. The filter key names were guessed in PJ-66; this checks them against the legacy \`usermeta\` table.`,
    '',
    ...table(['Key', 'Used for', 'Users with it', 'Result'], meta.keys.map((entry) => [`\`${entry.key}\``, entry.role, entry.users, MARK[entry.status]])),
  ]
  if (meta.otherAlertKeys.length) {
    lines.push('', '## Other `jr_alert*` keys in the legacy database', '', ...table(['Key', 'Users'], meta.otherAlertKeys.map((entry) => [`\`${entry.key}\``, entry.users])))
  }
  lines.push(...counts('Users by `jr_alert_status` value', meta.statusValues))
  if (meta.notes.length) lines.push('', ...meta.notes.map((note) => `- ${note}`))
  return `${lines.join('\n')}\n`
}

export const formatSummaryMarkdown = (report: VerifyReport): string => {
  const lines = [
    `# Import verification summary (${MARK[report.status]})`,
    '',
    `Tenant \`${report.tenant}\`, ${report.generatedAt}. Legacy counts come from a dry run of the importers; new counts are the tenant's documents with a legacy key. Nothing was written.`,
    '',
    ...table(
      ['Entity', 'Legacy', 'Skipped', 'Failed', 'To create', 'New', 'Legacy − new', 'Result'],
      report.entities.map((entity) => [
        entity.name,
        entity.legacy,
        entity.skipped,
        entity.failed,
        entity.pending,
        entity.kind === 'audit' ? 'n/a' : (entity.actual ?? 0),
        entity.kind === 'audit' ? 'n/a' : (entity.difference ?? 0),
        MARK[entity.status],
      ]),
    ),
  ]
  if (report.expectations.length) {
    lines.push('', '## Stated legacy figures', '', ...table(['Figure', 'Expected', 'Read', 'Result'], report.expectations.map((entry) => [entry.label, entry.expected, entry.actual ?? 'not read (the importer aborted)', MARK[entry.status]])))
  }
  if (report.legacyMeta) {
    const bad = report.legacyMeta.keys.filter((entry) => entry.status !== 'ok')
    lines.push('', `## Legacy alert meta keys: ${bad.length === 0 ? 'all found' : `${bad.length} not found`}`, '', 'See `legacy-meta-keys.md`.')
  }
  const flagged = report.entities.filter((entity) => entity.notes.length > 0)
  if (flagged.length) {
    lines.push('', '## Notes', '')
    for (const entity of flagged) for (const note of entity.notes) lines.push(`- **${entity.name}**: ${note}`)
  }
  return `${lines.join('\n')}\n`
}
