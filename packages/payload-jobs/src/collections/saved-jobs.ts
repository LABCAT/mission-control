import {
  APIError,
  ValidationError,
  type Access,
  type AccessResult,
  type CollectionBeforeValidateHook,
  type CollectionConfig,
  type PayloadRequest,
  type Where,
} from 'payload'

import { getUserTenantIDsByRole, hasTenantRole, type MissionControlUser } from '../access'
import { JOBS_SLUG } from './jobs'

/**
 * Saved Jobs (PJ-83). One document per seeker + job combination, per tenant.
 * Signed-in seekers can save/heart jobs from cards and detail pages.
 * Guests can see the save button but it prompts for sign-in.
 *
 * `user` is the seeker who saved the job.
 * `job` is the job that was saved.
 * `tenant` is the tenant the job belongs to.
 * Unique index: one document per (user, job) pair.
 */

export const SAVED_JOBS_SLUG = 'saved-jobs'

export interface SavedJobsAccess {
  /** Read: seeker can read their own saved jobs */
  read: Access
  /** Create: signed-in seeker can save a job */
  create: Access
  /** Delete: seeker can unsave their own saved job */
  delete: Access
}

/** The plain-text message is capped so an application cannot carry a book. */
export const SAVED_JOBS_MAX_ITEMS = 100

const userOf = (req: PayloadRequest): MissionControlUser | null =>
  (req.user as MissionControlUser | null | undefined) ?? null

/** Who may read saved jobs */
export const savedJobsReadAccess: Access = async ({ req }) => {
  const user = userOf(req)
  if (!user) return false
  if (isSeekerOnly(user)) return true
  // Employers and staff can see but not modify
  return hasTenantRole(user, user.tenantID ?? null, ['tenant-admin', 'editor'])
}

/** Who may create (save) a saved job */
export const savedJobsCreateAccess: Access = async ({ req }) => {
  const user = userOf(req)
  if (!user) return false
  // Only seekers can save jobs
  if (isSeekerOnly(user)) return true
  return false
}

/** Who may delete (unsave) a saved job */
export const savedJobsDeleteAccess: Access = async ({ req }) => {
  const user = userOf(req)
  if (!user) return false
  if (isSeekerOnly(user)) {
    // The seeker can only delete their own saved jobs
    const doc = await req.payload?.findByID({
      collection: SAVED_JOBS_SLUG,
      id: req.params.id,
    })
    if (doc && doc.user?.id === user.id) return true
  }
  return false
}

const isSeekerOnly = (user: MissionControlUser): boolean =>
  hasTenantRole(user, user.tenantID ?? null, ['seeker'])

/**
 * Saved Jobs Collection Config
 * - One document per seeker + job combination
 * - Unique index: one document per (user, job) pair per tenant
 */
export const SavedJobsCollection: CollectionConfig = {
  slug: SAVED_JOBS_SLUG,
  // uid: 'saved-jobs', // Consider adding if needed
  fields: [
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      access: {
        create: ({ req }) => {
          // The user is set from the session, not from the request body
          return false
        },
        read: true,
      },
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'job',
      type: 'relationship',
      relationTo: JOBS_SLUG,
      required: true,
      access: {
        create: ({ req }) => {
          // The job is set from the context, not from the request body
          return false
        },
        read: true,
      },
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'tenant',
      type: 'relationship',
      relationTo: 'tenants',
      required: true,
      access: {
        create: ({ req }) => {
          // The tenant is set from the job's tenant, not from the request body
          return false
        },
        read: true,
      },
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'createdAt',
      type: 'date',
      admin: {
        position: 'sidebar',
        readOnly: true,
      },
      defaultValue: () => new Date(),
    },
  ],
  // Unique index: one document per (user, job) pair per tenant
  // This is enforced at the database level via a unique index
  // In Payload, we use the `admin` and `access` fields to control this
  // but the uniqueness is handled by the database schema
  access: {
    ...savedJobsReadAccess,
    create: savedJobsCreateAccess,
    delete: savedJobsDeleteAccess,
  },
  versions: false, // PJ-80: set versions to false unless history is needed
}