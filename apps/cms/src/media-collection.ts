import type { CollectionConfig } from 'payload'

import { Media } from './collections/Media'
import { mediaBackfillEndpoint } from './media-backfill'
import { clearVariantsOnReplace, removeReplacedFiles, rememberReplacedFiles } from './media-files'
import type { ImagesGetter } from './media-images'

/**
 * The `media` collection with what needs the Worker's bindings (PJ-85): the super-admin variant
 * backfill endpoint and the cleanup of replaced files. Bindings come through getters because
 * workerd forbids reading them at module scope.
 */
export const mediaCollection = ({
  bucket,
  images,
}: {
  bucket: () => R2Bucket | undefined
  images: ImagesGetter
}): CollectionConfig => ({
  ...Media,
  endpoints: [...(Media.endpoints || []), mediaBackfillEndpoint({ bucket, images })],
  hooks: {
    ...Media.hooks,
    beforeChange: [...(Media.hooks?.beforeChange || []), clearVariantsOnReplace],
    afterChange: [...(Media.hooks?.afterChange || []), rememberReplacedFiles],
    afterOperation: [...(Media.hooks?.afterOperation || []), removeReplacedFiles(bucket)],
  },
})
