import { isSuperAdmin } from '@mission-control/payload-jobs'
import type { Endpoint, Payload, Where } from 'payload'

import {
  IMAGES_MAX_INPUT_BYTES,
  VARIANT_MIME_TYPES,
  VARIANT_NAMES,
  imagesPaused,
  resizeVariants,
  resumeImages,
  type ImagesGetter,
  type ImagesLike,
  type Resized,
} from './media-images'

// mission-control: backfill of image variants for files uploaded before the Images binding, and
// for the WordPress import, which copies originals straight into R2 (PJ-85). A super admin calls
// `POST /api/media/backfill-variants?limit=2&after=<cursor>` until it answers `done: true`.
//
// Re-running is safe: a document whose eight variants exist is not selected, only the missing
// variants of a partly done one are made, the variant names are fixed (so a second attempt
// overwrites its own earlier file), and the originals are only read, never rewritten. Cloudflare
// bills a source and its parameters once a month, so repeating a conversion costs nothing more.
//
// Workers limits: every call to R2 or the Images binding counts as a subrequest (50 on the free
// plan, 1,000 on paid) and one image takes about 22 (read, info, 8 conversions, 4 size checks, 8 writes), so the
// default batch is 2 images and the maximum 25. Each request also stops starting new images
// after `budgetMs`, so it ends well inside the Worker's time limit.

export const BACKFILL_DEFAULT_LIMIT = 2
export const BACKFILL_MAX_LIMIT = 25
const BACKFILL_BUDGET_MS = 20_000

export type BackfillResult = {
  /** Images that got at least one new variant. */
  converted: number
  /** True when no image after `nextCursor` still needs variants. */
  done: boolean
  dryRun: boolean
  failed: { id: number | string; reason: string }[]
  /** Free limit reached: stop, and call again after the month rolls over or the plan is raised. */
  limitReached: boolean
  /** Pass as `after` to continue. */
  nextCursor: null | number | string
  /** Dry run only: how many images still need variants, and the most unique transformations they cost. */
  pending?: { images: number; maxTransformations: number }
  /** Images that cannot get variants (a type the binding does not resize, or too large). */
  skipped: { id: number | string; reason: string }[]
}

type MediaDoc = {
  _objectKey?: null | string
  filename?: null | string
  filesize?: null | number
  height?: null | number
  id: number | string
  mimeType?: null | string
  prefix?: null | string
  variants?: Record<string, { filename?: null | string } | null | undefined> | null
  width?: null | number
}

const trimSlashes = (value?: null | string) => (value ?? '').replace(/^\/+|\/+$/g, '')

/** The R2 key Payload's storage adapter gives a file: `[prefix/][_objectKey/]filename`. */
export const storageKeyOf = (doc: Pick<MediaDoc, '_objectKey' | 'prefix'>, filename: string) =>
  [trimSlashes(doc.prefix), trimSlashes(doc._objectKey), filename].filter(Boolean).join('/')

const hasFile = (doc: MediaDoc, name: string) => Boolean(doc.variants?.[name]?.filename)
const missingNames = (doc: MediaDoc) => VARIANT_NAMES.filter((name) => !hasFile(doc, name))

/** Documents with a type that gets variants and at least one variant missing. */
const needsVariants = (after?: number | string): Where => ({
  and: [
    { mimeType: { in: VARIANT_MIME_TYPES } },
    { or: VARIANT_NAMES.map((name) => ({ [`variants.${name}.filename`]: { exists: false } })) },
    ...(after === undefined ? [] : [{ id: { greater_than: after } }]),
  ],
})

const stem = (filename: string) => filename.replace(/\.[^./]+$/, '')

const storeVariants = async (bucket: R2Bucket, doc: MediaDoc, results: Map<string, Resized>) => {
  const base = stem(doc.filename as string)
  const written = new Map<Resized, string>()
  const entries: Record<string, Record<string, unknown>> = {}

  for (const [name, resized] of results) {
    // Names that share one conversion (a small image) share one file.
    let filename = written.get(resized)
    if (!filename) {
      filename = `${base}-${resized.width}x${resized.height}.${resized.extension}`
      await bucket.put(storageKeyOf(doc, filename), resized.bytes, { httpMetadata: { contentType: resized.mimeType } })
      written.set(resized, filename)
    }
    entries[name] = {
      ...(doc._objectKey ? { _objectKey: doc._objectKey } : {}),
      filename,
      filesize: resized.bytes.length,
      height: resized.height,
      mimeType: resized.mimeType,
      ...(doc.prefix ? { prefix: doc.prefix } : {}),
      width: resized.width,
    }
  }

  return { entries, keys: [...written.values()].map((filename) => storageKeyOf(doc, filename)) }
}

export const backfillMediaVariants = async ({
  after,
  budgetMs = BACKFILL_BUDGET_MS,
  bucket,
  collection = 'media',
  dryRun = false,
  images,
  limit = BACKFILL_DEFAULT_LIMIT,
  payload,
}: {
  after?: number | string
  budgetMs?: number
  bucket: R2Bucket
  collection?: 'media'
  dryRun?: boolean
  images?: ImagesLike
  limit?: number
  payload: Payload
}): Promise<BackfillResult> => {
  const result: BackfillResult = {
    converted: 0,
    done: false,
    dryRun,
    failed: [],
    limitReached: false,
    nextCursor: after ?? null,
    skipped: [],
  }
  const started = Date.now()
  const size = Math.min(Math.max(1, Math.floor(limit) || BACKFILL_DEFAULT_LIMIT), BACKFILL_MAX_LIMIT)

  if (dryRun) {
    const { totalDocs } = await payload.count({ collection, overrideAccess: true, where: needsVariants(after) })
    result.pending = { images: totalDocs, maxTransformations: totalDocs * 4 }
    result.done = totalDocs === 0

    return result
  }
  if (!images) {
    result.failed.push({ id: '-', reason: 'The IMAGES binding is not available in this environment' })

    return result
  }

  // A manual run is a deliberate retry: forget an earlier limit pause on this isolate.
  if (imagesPaused()) resumeImages()

  const page = await payload.find({
    collection,
    depth: 0,
    limit: size,
    overrideAccess: true,
    pagination: false,
    showHiddenFields: true,
    sort: 'id',
    where: needsVariants(after),
  })
  const docs = page.docs as unknown as MediaDoc[]
  result.done = docs.length < size

  for (const doc of docs) {
    if (Date.now() - started > budgetMs) {
      result.done = false
      break
    }
    // The cursor moves past a document once it has been looked at, so one that never converts
    // cannot hold the batch up forever. (A limit stop moves it back, below.)
    const cursorBefore = result.nextCursor
    result.nextCursor = doc.id

    try {
      if (!doc.filename) {
        result.skipped.push({ id: doc.id, reason: 'no file' })
        continue
      }
      if ((doc.filesize ?? 0) > IMAGES_MAX_INPUT_BYTES) {
        result.skipped.push({ id: doc.id, reason: 'over the 20 MB the Images binding accepts' })
        continue
      }
      const original = await bucket.get(storageKeyOf(doc, doc.filename))
      if (!original) {
        result.failed.push({ id: doc.id, reason: 'original not found in R2' })
        continue
      }

      const missing = new Set<string>(missingNames(doc))
      const outcome = await resizeVariants({
        bytes: new Uint8Array(await original.arrayBuffer()),
        deadline: started + budgetMs,
        images,
        only: missing,
      })
      if (outcome.limitReached) {
        // The document is not finished: the next run selects it again, so the cursor stays put.
        result.limitReached = true
        result.done = false
        result.nextCursor = cursorBefore
      }
      if (outcome.results.size === 0) {
        if (outcome.limitReached) break
        result.failed.push({ id: doc.id, reason: 'the Images binding could not convert it' })
        continue
      }

      const { entries, keys } = await storeVariants(bucket, doc, outcome.results)
      try {
        await payload.update({
          collection,
          data: {
            variants: { ...(doc.variants ?? {}), ...entries },
            // The importer creates documents without their size.
            ...(!doc.width && outcome.dimensions ? { height: outcome.dimensions.height, width: outcome.dimensions.width } : {}),
          } as never,
          id: doc.id,
          overrideAccess: true,
        })
      } catch (error) {
        // Do not leave files the document does not know about (and delete would never remove).
        await Promise.allSettled(keys.map((key) => bucket.delete(key)))
        throw error
      }
      result.converted++
      // Variants made before the limit are kept; the rest wait for the next run.
      if (outcome.limitReached) break
    } catch (error) {
      result.failed.push({ id: doc.id, reason: error instanceof Error ? error.message : String(error) })
    }
  }

  return result
}

/** `POST /api/media/backfill-variants`: super admins only. See `backfillMediaVariants`. */
export const mediaBackfillEndpoint = ({ bucket, images }: { bucket: () => R2Bucket | undefined; images: ImagesGetter }): Endpoint => ({
  handler: async (req) => {
    if (!isSuperAdmin(req.user as never)) return Response.json({ error: 'Super admins only' }, { status: 403 })

    const r2 = bucket()
    if (!r2) return Response.json({ error: 'No R2 bucket in this environment' }, { status: 501 })

    const query = req.searchParams ?? new URL(req.url ?? 'http://localhost').searchParams
    const after = query.get('after')
    const result = await backfillMediaVariants({
      after: after === null || after === '' ? undefined : /^\d+$/.test(after) ? Number(after) : after,
      bucket: r2,
      dryRun: query.get('dryRun') === '1' || query.get('dryRun') === 'true',
      images: images(),
      limit: Number(query.get('limit')) || BACKFILL_DEFAULT_LIMIT,
      payload: req.payload,
    })

    return Response.json(result)
  },
  method: 'post',
  path: '/backfill-variants',
})
