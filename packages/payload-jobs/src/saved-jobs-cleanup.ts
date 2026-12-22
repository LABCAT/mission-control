import type { CollectionBeforeDeleteHook, CollectionConfig } from 'payload'

export type SavedJobsCleanupOptions = {
  /** The saved-jobs field that points at the collection being wrapped. */
  field: 'job' | 'user'
  savedJobsSlug: string
}

/**
 * Saved jobs keep `user` and `job` required, but the database foreign keys are
 * `ON DELETE set null`, so deleting a job or a user that has saved rows fails on the NOT NULL
 * column. This removes those rows first. It runs inside the delete's transaction (`req` is
 * passed), so if another guard refuses the delete, the saved rows come back.
 */
export const removeSavedJobsBeforeDelete =
  ({ field, savedJobsSlug }: SavedJobsCleanupOptions): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    await req.payload.delete({
      collection: savedJobsSlug as never,
      overrideAccess: true,
      req,
      where: { [field]: { equals: id } },
    })
  }

export const withSavedJobsCleanup = (
  collection: CollectionConfig,
  options: SavedJobsCleanupOptions,
): CollectionConfig => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    beforeDelete: [...(collection.hooks?.beforeDelete ?? []), removeSavedJobsBeforeDelete(options)],
  },
})
