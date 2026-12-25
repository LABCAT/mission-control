import type { Config, UploadTransformer } from 'payload'

import { cloudflareImagesTransformer, type ImagesGetter } from './media-images'
import { MEDIA_FORMATS, MEDIA_WIDTHS, mediaVariants } from './media-variants'

export { MEDIA_FORMATS, MEDIA_WIDTHS, mediaVariants }

/**
 * Declares the `variants` fields on `media` without processing anything, so the database
 * schema is the same everywhere. sharp's own `init` does this projection too.
 */
const variantFieldsOnly: UploadTransformer = {
  init: (config: Config) => ({
    ...config,
    collections: config.collections?.map((collection) =>
      collection.slug === 'media' && typeof collection.upload === 'object'
        ? {
            ...collection,
            upload: {
              ...collection.upload,
              variants: mediaVariants.map(({ name }) => ({ name })),
            },
          }
        : collection,
    ),
  }),
  // Core requires a MIME type; `canTransform` keeps this from ever touching a file.
  canTransform: () => false,
  mimeTypes: ['image/*'],
  slug: 'media-variant-fields',
}

/**
 * Resizing with sharp needs a native module that cannot load in workerd (importing it there
 * crashes the whole Worker), so sharp is only imported under Node: the CLI, tests and import
 * scripts. In Workers the variants come from the Cloudflare Images binding instead (PJ-85,
 * `./media-images`); `images` is a getter because workerd forbids reading a binding at module
 * scope, and without a binding an upload keeps its original only. The schema is identical
 * everywhere.
 */
export const createMediaTransformers = async (
  isWorkers: boolean,
  images: ImagesGetter = () => undefined,
): Promise<UploadTransformer[]> => {
  if (isWorkers) return [variantFieldsOnly, cloudflareImagesTransformer({ images })]

  const { sharpTransformer } = await import('@payloadcms/transformer-sharp')

  return [sharpTransformer({ collections: { media: { variants: mediaVariants } } })]
}
