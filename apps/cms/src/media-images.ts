import type { UploadTransformer } from 'payload'
import { uploadTransformerInternal } from 'payload/internal'

import { MEDIA_FORMATS, MEDIA_WIDTHS } from './media-variants'

// mission-control: image variants made with the Cloudflare Images binding (PJ-85). Resizing in
// the Worker cannot use sharp (native, cannot load in workerd), so uploads and the backfill call
// `env.IMAGES` instead. The binding is billed per unique transformation (a source image and its
// parameters; format and quality are not part of the key, so AVIF and WebP of one width are one
// transformation): 5,000 a month free, then US$0.50 per 1,000. Everything here fails soft: a
// missing binding, an unreadable image, a conversion error or the free limit all leave the
// original in place, and the upload still succeeds.

/** The part of the `IMAGES` binding this module uses. */
export type ImagesLike = Pick<ImagesBinding, 'info' | 'input'>
export type ImagesGetter = () => ImagesLike | undefined

/** What the binding throws once the plan's unique transformations for the month are used up. */
export const IMAGES_LIMIT_CODE = 9422
/** The binding takes at most 20 MB of input. */
export const IMAGES_MAX_INPUT_BYTES = 20 * 1024 * 1024
/** A GIF may be animated and a variant would freeze it, so GIFs keep only the original. */
export const VARIANT_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif']

const QUALITY = { avif: 60, webp: 78 } as const
/** Upload requests give up on further variants after this long and keep what they have. */
const UPLOAD_BUDGET_MS = 25_000
/** After the limit error, skip the binding for this long instead of failing every upload. */
const LIMIT_PAUSE_MS = 10 * 60_000

let pausedUntil = 0
export const imagesPaused = () => Date.now() < pausedUntil
export const pauseImages = () => {
  pausedUntil = Date.now() + LIMIT_PAUSE_MS
}
export const resumeImages = () => {
  pausedUntil = 0
}

export const isLimitError = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === IMAGES_LIMIT_CODE ||
  String((error as { message?: unknown } | null)?.message ?? '').includes(String(IMAGES_LIMIT_CODE))

export type VariantName = `w${(typeof MEDIA_WIDTHS)[number]}-${(typeof MEDIA_FORMATS)[number]}`
export const VARIANT_NAMES: VariantName[] = MEDIA_WIDTHS.flatMap((width) =>
  MEDIA_FORMATS.map((format): VariantName => `w${width}-${format}`),
)

export type Resized = {
  bytes: Uint8Array
  extension: (typeof MEDIA_FORMATS)[number]
  height: number
  mimeType: string
  width: number
}

export type ResizeOutcome = {
  /** Set when the binding read the image; absent for SVG or a file it could not decode. */
  dimensions?: { height: number; width: number }
  failures: number
  /** The free limit was hit: stop, and do not count the remaining variants as failed. */
  limitReached: boolean
  results: Map<VariantName, Resized>
}

const streamOf = (bytes: Uint8Array) => new Blob([bytes as BlobPart]).stream() as ReadableStream<Uint8Array>

/**
 * Makes the variants of one image, never enlarging it. A width the image is narrower than is
 * the image's own width, so those names share one conversion (one billed transformation).
 * Never throws: a variant that fails is left out of `results`.
 */
export const resizeVariants = async ({
  bytes,
  deadline = Date.now() + UPLOAD_BUDGET_MS,
  images,
  only,
}: {
  bytes: Uint8Array
  deadline?: number
  images: ImagesLike
  /** Only these names, when some already exist. */
  only?: ReadonlySet<string>
}): Promise<ResizeOutcome> => {
  const outcome: ResizeOutcome = { failures: 0, limitReached: false, results: new Map() }
  if (bytes.length > IMAGES_MAX_INPUT_BYTES) return outcome

  try {
    const info = await images.info(streamOf(bytes))
    if (!('width' in info) || !info.width || !info.height) return outcome
    outcome.dimensions = { height: info.height, width: info.width }
  } catch (error) {
    if (isLimitError(error)) outcome.limitReached = true
    else outcome.failures++
    return outcome
  }
  const { height: sourceHeight, width: sourceWidth } = outcome.dimensions

  // Variant widths grouped by the width actually produced.
  const byWidth = new Map<number, VariantName[]>()
  for (const name of VARIANT_NAMES) {
    if (only && !only.has(name)) continue
    const width = Math.min(Number(name.slice(1, name.indexOf('-'))), sourceWidth)
    byWidth.set(width, [...(byWidth.get(width) ?? []), name])
  }

  for (const [width, names] of byWidth) {
    if (outcome.limitReached || outcome.failures >= 3 || Date.now() > deadline) break
    const height = Math.max(1, Math.round((sourceHeight * width) / sourceWidth))

    await Promise.all(
      MEDIA_FORMATS.map(async (format) => {
        try {
          const result = await images
            .input(streamOf(bytes))
            .transform({ fit: 'scale-down', width })
            .output({ format: `image/${format}`, quality: QUALITY[format] })
          const resized: Resized = {
            bytes: new Uint8Array(await result.response().arrayBuffer()),
            extension: format,
            height,
            mimeType: result.contentType(),
            width,
          }
          for (const name of names) if (name.endsWith(`-${format}`)) outcome.results.set(name, resized)
        } catch (error) {
          if (isLimitError(error)) outcome.limitReached = true
          else outcome.failures++
        }
      }),
    )

    // The size comes from what the binding made, not from arithmetic on the source: a photo
    // stored sideways (EXIF orientation) comes out upright, so its width and height swap. The
    // two formats of a width have the same size, so one free `info()` call covers both.
    const made = names.map((name) => outcome.results.get(name)).find(Boolean)
    if (made) {
      try {
        const real = await images.info(streamOf(made.bytes))
        if ('width' in real && real.width && real.height) {
          for (const name of names) {
            const resized = outcome.results.get(name)
            if (resized) Object.assign(resized, { height: real.height, width: real.width })
          }
        }
      } catch {
        // Keep the computed size: a wrong-by-rounding size is better than losing the variant.
      }
    }
  }

  if (outcome.limitReached) pauseImages()

  return outcome
}

type Logger = { warn: (message: string) => void }

/**
 * Upload-time variants through the `IMAGES` binding. It joins the upload only while the binding
 * exists and the limit is not paused (`canTransform`), so with no binding Payload's own
 * handling applies: the original is stored, its size is probed, and no variant is made. The
 * work runs through Payload's upload bridge (the same hook the sharp transformer uses) so each
 * variant is stored beside the original in R2 and recorded in `variants`. Every size is always
 * answered, with a file or without one, so a replaced file never keeps its old variants.
 */
export const cloudflareImagesTransformer = ({
  collection = 'media',
  images,
  slug = 'cloudflare-images',
}: {
  collection?: string
  images: ImagesGetter
  slug?: string
}): UploadTransformer => {
  const transformer = {
    canTransform: ({ collectionSlug, operation }: { collectionSlug: string; operation: string }) =>
      operation === 'upload' && collectionSlug === collection && Boolean(images()) && !imagesPaused(),
    mimeTypes: VARIANT_MIME_TYPES,
    slug,
    // Core only plans transformers that can transform a file; the work is in the bridge below.
    transformFile: async () => ({ status: 'continue' as const }),
    [uploadTransformerInternal]: {
      handlesCollection: ({ collectionSlug }: { collectionSlug: string }) => collectionSlug === collection,
      prepareUpload: async ({ file, req }: { file: File; req: { payload: { logger: Logger } } }) => {
        const main = { fieldPath: 'filename' as const, file, mimeType: file.type }
        const none = VARIANT_NAMES.map((name) => ({ fieldPath: `variants.${name}` as const }))
        const binding = images()
        if (!binding) return [main, ...none]

        try {
          const outcome = await resizeVariants({ bytes: new Uint8Array(await file.arrayBuffer()), images: binding })
          if (outcome.limitReached) {
            req.payload.logger.warn('Cloudflare Images: monthly transformation limit reached; keeping originals only')
          } else if (outcome.failures > 0) {
            req.payload.logger.warn(`Cloudflare Images: ${outcome.failures} conversion(s) failed; keeping the original`)
          }

          return [
            { ...main, ...outcome.dimensions },
            ...VARIANT_NAMES.map((name) => {
              const resized = outcome.results.get(name)
              if (!resized) return { fieldPath: `variants.${name}` as const }

              return {
                fieldPath: `variants.${name}` as const,
                file: new File([resized.bytes as BlobPart], `variant.${resized.extension}`, { type: resized.mimeType }),
                height: resized.height,
                mimeType: resized.mimeType,
                width: resized.width,
              }
            }),
          ]
        } catch (error) {
          req.payload.logger.warn(`Cloudflare Images: conversion skipped (${error instanceof Error ? error.message : 'error'})`)

          return [main, ...none]
        }
      },
    },
  }

  return transformer as unknown as UploadTransformer
}
