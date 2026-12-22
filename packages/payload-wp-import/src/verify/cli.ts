import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { resolveTenant, selectImporters } from '../cli'
import { MysqlReader } from '../mysql-reader'
import type { ImportPayload, Importer } from '../types'
import { EXPECTATIONS, formatEntityMarkdown, formatMetaMarkdown, formatSummaryMarkdown, verifyImport, type VerifyReport } from './verify'

export const VERIFY_USAGE =
  'Usage: pnpm wp-verify --tenant <slug> [--only a,b] [--expect alerts=N] [--expect saved-job-users=N] [--out <dir>]\n' +
  `  --expect names: ${Object.keys(EXPECTATIONS).join(', ')}. Default --out: wp-verify-report`

export type VerifyCliArgs = {
  expect: Record<string, number>
  only?: string[]
  out: string
  tenant: string
}

export const DEFAULT_OUT_DIR = 'wp-verify-report'

/** Parse `--tenant <slug> [--only a,b] [--expect name=N]... [--out dir]`. Throws on bad input. */
export const parseVerifyArgs = (argv: string[]): VerifyCliArgs => {
  let tenant: string | undefined
  let only: string[] | undefined
  let out = DEFAULT_OUT_DIR
  const expect: Record<string, number> = {}

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const [flag, inline] = arg.startsWith('--') ? arg.split(/=(.*)/s) : [arg, undefined]
    const value = () => {
      const next = inline ?? argv[++i]
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`)
      return next
    }
    if (flag === '--tenant') tenant = value()
    else if (flag === '--out') out = value()
    else if (flag === '--only') {
      only = value().split(',').map((name) => name.trim()).filter(Boolean)
      if (only.length === 0) throw new Error('--only needs at least one entity')
    } else if (flag === '--expect') {
      const raw = value()
      const [name, figure] = raw.split(/=(.*)/s)
      const expected = Number(figure)
      if (!name || !EXPECTATIONS[name]) throw new Error(`Unknown --expect name "${name}". Known: ${Object.keys(EXPECTATIONS).join(', ')}`)
      if (figure === undefined || figure.trim() === '' || !Number.isInteger(expected) || expected < 0) {
        throw new Error(`--expect ${name} needs a whole number, got "${figure ?? ''}"`)
      }
      expect[name] = expected
    } else if (arg.startsWith('--')) throw new Error(`Unknown option ${flag}`)
    else throw new Error(`Unexpected argument "${arg}"`)
  }

  if (!tenant) throw new Error('--tenant <slug> is required')
  return { expect, only, out, tenant }
}

/** The importers to verify: all of them, or the named ones plus what they depend on. */
export const selectVerifyImporters = (registry: Record<string, Importer>, only?: string[]): Importer[] => {
  if (!only) return selectImporters(registry, 'all')
  const selected = new Map<string, Importer>()
  for (const name of only) for (const importer of selectImporters(registry, name)) selected.set(importer.name, importer)
  return [...selected.values()]
}

/** Write `summary.md`, `<entity>.md` and (when checked) `legacy-meta-keys.md`. Returns the paths. */
export const writeReports = async (report: VerifyReport, dir: string): Promise<string[]> => {
  await mkdir(dir, { recursive: true })
  const context = { generatedAt: report.generatedAt, tenant: report.tenant }
  const files: [string, string][] = [['summary.md', formatSummaryMarkdown(report)]]
  for (const entity of report.entities) {
    // Importer names are registry keys; refuse anything that could leave the directory.
    if (!/^[a-z0-9-]+$/.test(entity.name)) throw new Error(`Unsafe entity name "${entity.name}"`)
    files.push([`${entity.name}.md`, formatEntityMarkdown(entity, context)])
  }
  if (report.legacyMeta) files.push(['legacy-meta-keys.md', formatMetaMarkdown(report.legacyMeta, context)])
  for (const [name, text] of files) await writeFile(join(dir, name), text)
  return files.map(([name]) => join(dir, name))
}

export type RunVerifyCliOptions = {
  argv: string[]
  log?: (line: string) => void
  now?: () => Date
  payload: ImportPayload
  /** Defaults to a reader built from `WP_IMPORT_MYSQL_URL`. */
  reader?: MysqlReader
  registry: Record<string, Importer>
  tenantsSlug?: string
  /** Writes the files. Default: `writeReports`. */
  write?: (report: VerifyReport, dir: string) => Promise<string[]>
}

/**
 * Run the verification. Exit codes: 0 every entity matches (warnings allowed), 1 a count
 * mismatch, failed row or unconfirmed legacy figure, 2 bad usage or no database.
 */
export const runVerifyCli = async (options: RunVerifyCliOptions): Promise<number> => {
  const log = options.log ?? console.log
  let args: VerifyCliArgs
  let importers: Importer[]
  let tenant: number | string
  try {
    args = parseVerifyArgs(options.argv)
    importers = selectVerifyImporters(options.registry, args.only)
    tenant = await resolveTenant(options.payload, args.tenant, options.tenantsSlug)
  } catch (error) {
    log(`${error instanceof Error ? error.message : String(error)}\n${VERIFY_USAGE}`)
    return 2
  }

  let ownReader: MysqlReader | undefined
  try {
    // Inside the guard: a missing `WP_IMPORT_MYSQL_URL` makes the constructor throw.
    const reader = options.reader ?? (ownReader = new MysqlReader())
    const report = await verifyImport({ expect: args.expect, importers, now: options.now, payload: options.payload, reader, tenant, tenantSlug: args.tenant })
    const files = await (options.write ?? writeReports)(report, args.out)
    log(formatSummaryMarkdown(report))
    log(`Wrote ${files.length} file(s) to ${args.out}`)
    return report.status === 'fail' ? 1 : 0
  } catch (error) {
    log(`Verification could not run: ${error instanceof Error ? error.message : String(error)}`)
    return 2
  } finally {
    await ownReader?.close()
  }
}
