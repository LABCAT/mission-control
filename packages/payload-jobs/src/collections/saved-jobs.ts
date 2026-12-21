import type { Access, CollectionConfig, CollectionSlug, FieldAccess } from 'payload'

import { isSeekerOnly, isSuperAdmin, type MissionControlUser } from '../access'
import { JOBS_SLUG } from './jobs'

/**
 * Saved jobs (PJ-83). One document per seeker + job. The seeker dashboard on the Astro sites
 * lists them. Writes go through the endpoints in `saved-jobs-endpoints.ts`, which set `user`
 * from the session and `tenant` from the job, so no request body can choose either.
 */

export const SAVED_JOBS_SLUG = 'saved-jobs'

/** The most saved jobs one list request returns. */
export const SAVED_JOBS_MAX_ITEMS = 100

export type SavedJobsCollectionOptions = {
  jobsSlug?: string
  slug?: string
  /** The tenants collection, in multi-tenant mode. Without it the collection has no tenant field. */
  tenantsSlug?: null | string
  usersSlug?: string
}

const userOf = (req: { user?: unknown }): MissionControlUser | null =>
  (req.user as MissionControlUser | null | undefined) ?? null

/** Seekers see and remove only their own saved jobs; super admins see all. Nobody else. */
const ownOrSuperAdmin: Access = ({ req }) => {
  const user = userOf(req)
  if (!user) return false
  if (isSuperAdmin(user)) return true
  if (isSeekerOnly(user) && user.id !== undefined) return { user: { equals: user.id } }

  return false
}

/** Saved jobs are only created by the endpoints (system writes). */
const noWriteAccess: Access = () => false
const noFieldWrite: FieldAccess = () => false

export const savedJobsCollection = ({
  jobsSlug = JOBS_SLUG,
  slug = SAVED_JOBS_SLUG,
  tenantsSlug = null,
  usersSlug = 'users',
}: SavedJobsCollectionOptions = {}): CollectionConfig => ({
  slug,
  access: {
    create: noWriteAccess,
    delete: ownOrSuperAdmin,
    read: ownOrSuperAdmin,
    update: noWriteAccess,
  },
  admin: { defaultColumns: ['user', 'job', 'createdAt'] },
  fields: [
    {
      name: 'user',
      type: 'relationship',
      access: { create: noFieldWrite, update: noFieldWrite },
      index: true,
      relationTo: usersSlug as CollectionSlug,
      required: true,
    },
    {
      name: 'job',
      type: 'relationship',
      access: { create: noFieldWrite, update: noFieldWrite },
      index: true,
      relationTo: jobsSlug as CollectionSlug,
      required: true,
    },
    {
      // mission-control: PJ-66. Set by the WordPress import (`wp-starred:<user>:<job>`) so a
      // re-run finds the saved job it made. Empty for saved jobs made on the site.
      name: 'legacyRef',
      type: 'text',
      access: { create: noFieldWrite, update: noFieldWrite },
      admin: { hidden: true, readOnly: true },
      index: true,
    },
    ...(tenantsSlug === null
      ? []
      : [
          {
            // Copied from the job by the endpoint.
            name: 'tenant',
            type: 'relationship' as const,
            access: { create: noFieldWrite, update: noFieldWrite },
            index: true,
            relationTo: tenantsSlug as CollectionSlug,
          },
        ]),
  ],
  // One saved job per seeker and job.
  indexes: [{ fields: ['user', 'job'], unique: true }],
  versions: false,
})
