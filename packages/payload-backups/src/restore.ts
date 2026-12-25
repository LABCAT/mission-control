/**
 * Restore a backup into an EMPTY database (migrated, no rows) and, optionally, an empty bucket.
 * Run it from Node (see docs/BACKUPS.md): it needs the destination's credentials and the
 * encryption key, and reads parts one at a time.
 */
import type { CollectionSlug, GlobalSlug, Payload } from 'payload'

import { decryptTransform, gunzipBytes, importBackupKey, bytesToHex, type BackupKey } from './crypto'
import type { S3Client } from './s3'

type AnyRecord = Record<string, any>

export type RestoreManifest = {
  collections: { docs: number; parts: { bytes: number; docs: number; key: string }[]; slug: string }[]
  files: { copied: number; prefix: string }
  globals: null | { key: string; slugs: string[] }
  keyFingerprint: string
  runId: string
}

export type RestoreResult = {
  collections: Record<string, number>
  dangling: string[]
  fileErrors: string[]
  files: number
  globals: number
  runId: string
}

/** Newest run (by id, which starts with its UTC time) that has a manifest. */
export const latestRunId = async (s3: S3Client, prefix: string): Promise<null | string> => {
  let best: null | string = null
  let token: string | undefined
  do {
    const page = await s3.list({ prefix: `${prefix}db/`, token })
    for (const object of page.objects) {
      const match = /^db\/(\d{8}T\d{6}Z-[a-z0-9]{6})\/manifest\.json$/.exec(object.key.slice(prefix.length))
      if (match && (!best || match[1]! > best)) best = match[1]!
    }
    token = page.next
  } while (token)

  return best
}

const download = async (s3: S3Client, key: string): Promise<Response> => {
  const response = await s3.get(key)
  if (!response) throw new Error(`Backup object is missing: ${key}`)

  return response
}

/** The decrypted, gunzipped lines of one part. */
export const readBackupPart = async (s3: S3Client, key: BackupKey, objectKey: string): Promise<string[]> => {
  const response = await download(s3, objectKey)
  const plain = new Uint8Array(await new Response(response.body!.pipeThrough(decryptTransform(key))).arrayBuffer())
  const text = new TextDecoder().decode(await gunzipBytes(plain))

  return text.split('\n').filter((line) => line.length > 0)
}

const RELATION_TYPES = new Set(['relationship', 'upload'])

/** A required, single-target, single-value relationship: a NOT NULL foreign key column. */
const isHardLink = (field: AnyRecord) => Boolean(field.required) && !field.hasMany && typeof field.relationTo === 'string'

const hardTargets = (fields: AnyRecord[]): string[] => {
  const out: string[] = []
  for (const field of fields) {
    if (RELATION_TYPES.has(field.type) && isHardLink(field)) out.push(field.relationTo)
    else if (field.type === 'tabs') for (const tab of field.tabs) out.push(...hardTargets(tab.fields))
    else if (field.type === 'blocks') for (const block of field.blocks ?? []) out.push(...hardTargets(block.fields))
    else if (Array.isArray(field.fields)) out.push(...hardTargets(field.fields))
  }

  return out
}

/** Collections ordered so that what a required relationship points at is restored first. */
export const restoreOrder = (slugs: string[], fieldsOf: (slug: string) => AnyRecord[]): string[] => {
  const ordered: string[] = []
  const seen = new Set<string>()
  const visit = (slug: string) => {
    if (seen.has(slug)) return
    seen.add(slug)
    for (const target of hardTargets(fieldsOf(slug))) if (slugs.includes(target) && target !== slug) visit(target)
    ordered.push(slug)
  }
  for (const slug of slugs) visit(slug)

  return ordered
}

/**
 * A copy of `data` without relationship and upload values, so documents can be inserted in any
 * order (the foreign keys behind them are filled in on the second pass).
 */
export const withoutRelations = (fields: AnyRecord[], data: AnyRecord): AnyRecord => {
  const out: AnyRecord = { ...data }
  const clean = (field: AnyRecord, target: AnyRecord) => {
    if (!field.name) return
    if (!(field.name in target) || target[field.name] === null || target[field.name] === undefined) return
    const perValue = (value: any): any => {
      switch (field.type) {
        case 'group':
          return withoutRelations(field.fields, value)
        case 'array':
          return Array.isArray(value) ? value.map((row) => withoutRelations(field.fields, row)) : value
        case 'blocks':
          return Array.isArray(value)
            ? value.map((row) => {
                const block = field.blocks?.find((b: AnyRecord) => b.slug === row?.blockType)

                return block ? withoutRelations(block.fields, row) : row
              })
            : value
        default:
          return value
      }
    }
    if (RELATION_TYPES.has(field.type)) {
      // A required single relationship is a NOT NULL foreign key column: it has to be there on
      // insert, so those targets are restored first (see restoreOrder). Everything else is put back later.
      if (!isHardLink(field)) delete target[field.name]

      return
    }
    if (field.type === 'tabs') return
    if (!['group', 'array', 'blocks'].includes(field.type)) return
    const value = target[field.name]
    // A localized field is stored per locale: { en: ..., mi: ... }.
    target[field.name] = field.localized && value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).map(([locale, v]) => [locale, perValue(v)]))
      : perValue(value)
  }
  const walk = (list: AnyRecord[], target: AnyRecord) => {
    for (const field of list) {
      if (field.type === 'row' || field.type === 'collapsible') walk(field.fields, target)
      else if (field.type === 'tabs') {
        for (const tab of field.tabs) {
          if (tab.name) {
            if (target[tab.name] && typeof target[tab.name] === 'object') {
              target[tab.name] = tab.localized
                ? Object.fromEntries(Object.entries(target[tab.name]).map(([l, v]) => [l, withoutRelations(tab.fields, v as AnyRecord)]))
                : withoutRelations(tab.fields, target[tab.name])
            }
          } else walk(tab.fields, target)
        }
      } else clean(field, target)
    }
  }
  walk(fields, out)

  return out
}

const tableOf = (payload: Payload, slug: string): null | string => {
  const table = (payload.db as AnyRecord).tables?.[slug.replace(/-/g, '_')] ?? (payload.db as AnyRecord).tables?.[slug]
  const name = table?.[Symbol.for('drizzle:Name')]

  return typeof name === 'string' ? name : null
}

const sequenceOf = async (payload: Payload, slug: string): Promise<null | string> => {
  const db = payload.db as AnyRecord
  const table = tableOf(payload, slug)
  if (!table || typeof db.pool?.query !== 'function') return null
  const result = await db.pool.query(`select pg_get_serial_sequence($1, 'id') as seq`, [`"${db.schemaName ?? 'public'}"."${table}"`])

  return result.rows[0]?.seq ?? null
}

/** Inserted ids bypassed the serial sequences; move them past the highest id. */
const resetSequences = async (payload: Payload, slugs: string[]) => {
  const db = payload.db as AnyRecord
  if (typeof db.pool?.query !== 'function') return
  const schema = db.schemaName ?? 'public'
  for (const slug of slugs) {
    const table = tableOf(payload, slug)
    if (!table) continue
    const qualified = `"${schema}"."${table}"`
    const sequence = await db.pool.query(`select pg_get_serial_sequence($1, 'id') as seq`, [qualified])
    const name = sequence.rows[0]?.seq
    if (name) await db.pool.query(`select setval($1, greatest((select coalesce(max(id), 0) from ${qualified}), 1))`, [name])
  }
}

export type RestoreOptions = {
  /** Restore into a database that already has rows (documents are inserted regardless). Off by default. */
  allowNonEmpty?: boolean
  /** Base64 BACKUP_ENCRYPTION_KEY. */
  encryptionKey: string
  /** Restore the mirrored files into this bucket (S3 API, e.g. R2). Left out, files are not restored. */
  filesTarget?: S3Client
  log?: (message: string) => void
  payload: Payload
  /** The key prefix the backup was written under (BACKUP_S3_PREFIX). */
  prefix: string
  /** Default: the newest run. */
  runId?: string
  source: S3Client
}

export const restoreBackup = async ({
  allowNonEmpty = false,
  encryptionKey,
  filesTarget,
  log = () => undefined,
  payload,
  prefix,
  runId,
  source,
}: RestoreOptions): Promise<RestoreResult> => {
  const key = await importBackupKey(encryptionKey)
  const id = runId ?? (await latestRunId(source, prefix))
  if (!id) throw new Error('No completed backup found at the destination.')
  const manifest = (await (await download(source, `${prefix}db/${id}/manifest.json`)).json()) as RestoreManifest
  if (manifest.keyFingerprint !== bytesToHex(key.fingerprint)) {
    throw new Error('BACKUP_ENCRYPTION_KEY is not the key this backup was encrypted with.')
  }

  const known = new Set<string>(payload.config.collections.map((collection) => collection.slug))
  const missing = manifest.collections.filter((c) => !known.has(c.slug)).map((c) => c.slug)
  if (missing.length > 0) throw new Error(`This backup has collections the code does not know: ${missing.join(', ')}. Restore with the version of the code it was taken from.`)

  if (!allowNonEmpty) {
    for (const { slug } of manifest.collections) {
      const { totalDocs } = await payload.count({ collection: slug as CollectionSlug, overrideAccess: true })
      if (totalDocs > 0) throw new Error(`The database is not empty (${slug} has ${totalDocs} documents). Restore into a freshly migrated, empty database.`)
    }
  }

  const result: RestoreResult = { collections: {}, dangling: [], fileErrors: [], files: 0, globals: 0, runId: id }
  const needsSecondPass: Record<string, number> = {}

  const fieldsOf = (slug: string) => payload.collections[slug as CollectionSlug].config.fields as AnyRecord[]
  const order = restoreOrder(manifest.collections.map((c) => c.slug), fieldsOf)
  const byOrder = order.map((slug) => manifest.collections.find((c) => c.slug === slug)!)

  // Pass 1: every document without its relationships (bar required ones, whose targets come first).
  for (const entry of byOrder) {
    const fields = fieldsOf(entry.slug)
    const sequence = await sequenceOf(payload, entry.slug)
    result.collections[entry.slug] = 0
    for (const part of entry.parts) {
      for (const line of await readBackupPart(source, key, part.key)) {
        const doc = JSON.parse(line) as AnyRecord
        const stripped = withoutRelations(fields, doc)
        // The adapter numbers new rows from the sequence: point it at this document's id.
        if (sequence && typeof doc.id === 'number') await (payload.db as AnyRecord).pool.query('select setval($1, $2, false)', [sequence, doc.id])
        await payload.db.create({ collection: entry.slug as CollectionSlug, data: stripped })
        if (JSON.stringify(stripped) !== JSON.stringify(doc)) needsSecondPass[entry.slug] = (needsSecondPass[entry.slug] ?? 0) + 1
        result.collections[entry.slug]! += 1
      }
    }
    log(`restored ${entry.slug}: ${result.collections[entry.slug]} documents`)
  }

  await resetSequences(payload, order)

  // Pass 2: put the relationships back, now that everything they point at exists.
  for (const entry of byOrder) {
    if (!needsSecondPass[entry.slug]) continue
    for (const part of entry.parts) {
      for (const line of await readBackupPart(source, key, part.key)) {
        const doc = JSON.parse(line) as AnyRecord
        try {
          await payload.db.updateOne({ collection: entry.slug as CollectionSlug, data: doc, id: doc.id })
        } catch {
          // The export is not a single instant: a target deleted while it ran leaves a dangling link.
          result.dangling.push(`${entry.slug}/${doc.id}`)
        }
      }
    }
    log(`relationships restored for ${entry.slug}`)
  }

  if (manifest.globals) {
    for (const line of await readBackupPart(source, key, manifest.globals.key)) {
      const { data, slug } = JSON.parse(line) as { data: AnyRecord; slug: string }
      const existing = await payload.db.findGlobal({ slug: slug as GlobalSlug }).catch(() => null)
      if (existing && Object.keys(existing).length > 0 && existing.id !== undefined) await payload.db.updateGlobal({ data, slug: slug as GlobalSlug })
      else await payload.db.createGlobal({ data, slug: slug as GlobalSlug })
      result.globals += 1
    }
    log(`restored ${result.globals} globals`)
  }

  if (filesTarget) {
    const filesPrefix = manifest.files.prefix
    let token: string | undefined
    do {
      const page = await source.list({ prefix: filesPrefix, token })
      for (const object of page.objects) {
        try {
          const response = await download(source, object.key)
          const plain = new Uint8Array(await new Response(response.body!.pipeThrough(decryptTransform(key))).arrayBuffer())
          const contentType = decodeURIComponent(response.headers.get('x-amz-meta-ct') ?? 'application/octet-stream')
          await filesTarget.put(object.key.slice(filesPrefix.length), { body: plain, contentType })
          result.files += 1
        } catch {
          // Not something the backup wrote (or damaged): report it, carry on with the rest.
          result.fileErrors.push(object.key.slice(filesPrefix.length))
        }
      }
      token = page.next
    } while (token)
    log(`restored ${result.files} files`)
  }

  return result
}
