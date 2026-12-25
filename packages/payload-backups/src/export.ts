import type { CollectionSlug, GlobalSlug, Payload } from 'payload'

import { encryptBytes, gzipBytes, type BackupKey } from './crypto'
import type { S3Client } from './s3'

const encoder = new TextEncoder()
export const EXPORT_PAGE = 100

type AnyDoc = Record<string, unknown> & { id?: number | string }

/** Collections to export: everything except Payload's own `payload-*` ones and `exclude`. */
export const exportableCollections = (payload: Payload, exclude: string[]): string[] =>
  payload.config.collections.map((collection) => collection.slug).filter((slug) => !slug.startsWith('payload-') && !exclude.includes(slug))

export const partKey = (runPrefix: string, slug: string, part: number) => `${runPrefix}${slug}/${String(part).padStart(6, '0')}.ndjson.gz.enc`

/** Gzip, then encrypt, then upload. Returns the encrypted size. */
export const uploadPart = async (s3: S3Client, key: BackupKey, objectKey: string, lines: string[]): Promise<number> => {
  const plain = encoder.encode(`${lines.join('\n')}\n`)
  const sealed = await encryptBytes(key, await gzipBytes(plain))
  await s3.put(objectKey, { body: sealed, contentType: 'application/octet-stream' })

  return sealed.length
}

/**
 * Reads the next part of a collection with the local API, by id (so it can resume from the last
 * id): every locale, hidden fields (the password hash and salt a restore needs), relationships as
 * ids. Stops once `partBytes` of JSON are collected or the collection is exhausted.
 */
export const readPart = async (
  payload: Payload,
  slug: string,
  after: null | number | string,
  partBytes: number,
  pageSize = EXPORT_PAGE,
): Promise<{ done: boolean; last: null | number | string; lines: string[] }> => {
  const lines: string[] = []
  let size = 0
  let last = after

  for (;;) {
    const result = await payload.find({
      collection: slug as CollectionSlug,
      depth: 0,
      fallbackLocale: false,
      limit: pageSize,
      locale: 'all',
      overrideAccess: true,
      pagination: false,
      showHiddenFields: true,
      sort: 'id',
      ...(last === null ? {} : { where: { id: { greater_than: last } } }),
    })
    const docs = result.docs as unknown as AnyDoc[]
    for (const doc of docs) {
      const line = JSON.stringify(doc)
      lines.push(line)
      size += line.length
    }
    if (docs.length > 0) last = docs[docs.length - 1]!.id ?? last
    if (docs.length < pageSize) return { done: true, last, lines }
    if (size >= partBytes) return { done: false, last, lines }
  }
}

/** Every global, one line each. */
export const readGlobals = async (payload: Payload, slugs: string[]): Promise<string[]> => {
  const lines: string[] = []
  for (const slug of slugs) {
    const data = await payload.findGlobal({
      depth: 0,
      fallbackLocale: false,
      locale: 'all',
      overrideAccess: true,
      showHiddenFields: true,
      slug: slug as GlobalSlug,
    })
    lines.push(JSON.stringify({ data, slug }))
  }

  return lines
}
