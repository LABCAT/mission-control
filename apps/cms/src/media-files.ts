import type { CollectionAfterChangeHook, CollectionAfterOperationHook, CollectionBeforeChangeHook } from 'payload'

import { storageKeyOf } from './media-backfill'

// mission-control: remove the files a replaced upload leaves behind (PJ-85). Payload 4.0.0-beta.7
// deletes a document's files with it, but when an upload is replaced it removes the old ones only
// for versioned collections, so the old original and every old variant stayed in R2 for ever.
// The new variants made at upload time (and by the backfill) make that leak eight files bigger.
// Deleting is idempotent, so this is harmless once Payload does it itself.

type Representation = {
  _objectKey?: null | string
  filename?: null | string
  prefix?: null | string
}
type FileDoc = Representation & {
  id?: number | string
  original?: null | Representation
  variants?: Record<string, null | Representation | undefined> | null
}

/** Every R2 key a document owns: the file, its original and each variant. */
export const keysOf = (doc: FileDoc): Set<string> => {
  const keys = new Set<string>()
  const add = (representation: null | Representation | undefined) => {
    if (!representation?.filename) return
    keys.add(
      storageKeyOf(
        {
          // A variant stored beside the original may not repeat the folder.
          _objectKey: representation._objectKey ?? doc._objectKey,
          prefix: representation.prefix ?? doc.prefix,
        },
        representation.filename,
      ),
    )
  }
  add(doc)
  add(doc.original)
  for (const variant of Object.values(doc.variants ?? {})) add(variant)

  return keys
}

const STASH = 'mediaReplacedFiles'

const NO_VARIANT = { filename: null, filesize: null, height: null, mimeType: null, url: null, width: null }

/**
 * A replacement upload that made no variants (no binding, the limit, a GIF) keeps the old
 * document's `variants`, which point at files that are about to be deleted. A variant belongs to
 * the new upload only when it sits in the new upload's `_objectKey` folder; any other is cleared.
 */
export const clearVariantsOnReplace: CollectionBeforeChangeHook = ({ data, operation, req }) => {
  const variants = data?.variants as Record<string, null | Representation | undefined> | undefined
  if (operation !== 'update' || !req.file || !data?._objectKey || !variants) return data

  const stale = Object.entries(variants).filter(([, v]) => v?.filename && v._objectKey !== data._objectKey)
  if (stale.length === 0) return data

  return { ...data, variants: { ...variants, ...Object.fromEntries(stale.map(([name]) => [name, { ...NO_VARIANT }])) } }
}

/** Remembers what each updated document owned before the update. */
export const rememberReplacedFiles: CollectionAfterChangeHook = ({ doc, operation, previousDoc, req }) => {
  if (operation !== 'update' || !previousDoc || req.context?.skipCloudStorage) return doc
  const stash = (req.context[STASH] ??= new Map()) as Map<number | string, Set<string>>
  if (!stash.has(doc.id)) stash.set(doc.id, keysOf(previousDoc as FileDoc))

  return doc
}

/**
 * After the whole update (the storage adapter has uploaded the new files by then) deletes the
 * old keys the saved document no longer uses.
 */
export const removeReplacedFiles =
  (bucket: () => R2Bucket | undefined): CollectionAfterOperationHook =>
  async ({ operation, req, result }) => {
    const stash = req.context?.[STASH] as Map<number | string, Set<string>> | undefined
    const r2 = bucket()
    if (!stash || !r2 || (operation !== 'updateByID' && operation !== 'update')) return result

    const docs = (operation === 'updateByID' ? [result] : (result as { docs?: unknown[] }).docs ?? []) as FileDoc[]
    for (const doc of docs) {
      const before = doc.id === undefined ? undefined : stash.get(doc.id)
      if (!before) continue
      const keep = keysOf(doc)
      for (const key of before) {
        if (keep.has(key)) continue
        try {
          await r2.delete(key)
        } catch (error) {
          req.payload.logger.warn(`Could not delete replaced file ${key}: ${error instanceof Error ? error.message : error}`)
        }
      }
      stash.delete(doc.id as number | string)
    }

    return result
  }
