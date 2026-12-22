import type { CollectionConfig, CollectionSlug, Endpoint, PayloadRequest, Where } from 'payload'

import { getUserTenantIDs, isSeekerOnly, type MissionControlUser } from './access'
import { SAVED_JOBS_MAX_ITEMS } from './collections/saved-jobs'
import { tenantIDOf } from './catalog'
import { isLiveJob } from './job-status'
import { getSiteKeyHeader, resolveSiteKey } from './site-keys'
import { DEFAULT_PAYLOAD_JOBS_SLUGS, type PayloadJobsCollectionSlugs } from './slugs'

/**
 * Saved jobs endpoints (PJ-83), for the seeker dashboard and the save buttons on the Astro sites.
 * Seeker-only: every handler checks the session, then reads and writes as the system, always
 * filtered to the signed-in seeker.
 *
 * - `GET /api/saved-jobs`                 the seeker's saved jobs, newest first
 * - `POST /api/saved-jobs`                save a job: `{ "jobId": … }`
 * - `DELETE /api/saved-jobs/:id`          remove one of the seeker's saved jobs
 * - `GET /api/saved-jobs/:jobId/is-saved` `{ "saved": boolean }`
 *
 * Tenancy: a site calls these with its site key, and then every handler only sees and writes the
 * saved jobs of that site's tenant. A seeker who belongs to two sites sees one site's list on that
 * site, never the other's. Without a site key (a direct call), the seeker's own tenants apply.
 * An aggregate site key is not a tenant, so it narrows nothing. A site key that is sent but
 * unknown sees nothing.
 *
 * A seeker keeps at most `SAVED_JOBS_MAX_ITEMS` saved jobs (per site), which is also what the
 * list returns, so every saved job is always listed and can be removed.
 */

export const SAVED_JOBS_PATH = '/'
export const SAVED_JOB_PATH = '/:id'
export const SAVED_JOB_IS_SAVED_PATH = '/:jobId/is-saved'

export type SavedJobsEndpointOptions = {
  slugs?: PayloadJobsCollectionSlugs
  /** Multi-tenant mode: a seeker can only save jobs of a site they belong to. Default true. */
  tenantScoped?: boolean
}

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const json = (body: unknown, status = 200) =>
  Response.json(body, { headers: { 'cache-control': 'private, no-store' }, status })

const userOf = (req: PayloadRequest): MissionControlUser | null =>
  (req.user as MissionControlUser | null | undefined) ?? null

/** The signed-in seeker, or the response to send instead. */
const seekerOf = (
  req: PayloadRequest,
): { response: Response } | { tenantIDs: (number | string)[]; userID: number | string } => {
  const user = userOf(req)
  if (!user || user.id === undefined) return { response: json({ error: 'unauthorised' }, 401) }
  if (!isSeekerOnly(user)) return { response: json({ error: 'forbidden' }, 403) }

  return { tenantIDs: getUserTenantIDs(user), userID: user.id }
}

/**
 * The tenants this request may touch: the site key's tenant when the seeker belongs to it, else
 * nothing. With no site key (or an aggregate one), the seeker's own tenants.
 */
const scopeOf = async (
  req: PayloadRequest,
  seekerTenantIDs: (number | string)[],
  tenantScoped: boolean,
): Promise<(number | string)[] | null> => {
  if (!tenantScoped) return null
  const key = await resolveSiteKey(req)
  // A key that was sent but does not resolve (revoked, mistyped) is a site we cannot name: fail
  // closed with nothing, never fall back to the seeker's other tenants.
  if (!key) return getSiteKeyHeader(req) ? [] : seekerTenantIDs
  if (key.isAggregate) return seekerTenantIDs

  return seekerTenantIDs.map(String).includes(String(key.tenantID)) ? [key.tenantID] : []
}

const inScope = (scope: (number | string)[] | null): Where[] =>
  scope ? [{ tenant: { in: scope } }] : []

const routeParam = (req: PayloadRequest, name: string): null | number | string => {
  const value = req.routeParams?.[name]

  return typeof value === 'string' || typeof value === 'number' ? value : null
}

export const listSavedJobsEndpoint = (options: SavedJobsEndpointOptions = {}): Endpoint => {
  const slugs = options.slugs ?? DEFAULT_PAYLOAD_JOBS_SLUGS
  const tenantScoped = options.tenantScoped ?? true

  return {
    handler: async (req) => {
      const seeker = seekerOf(req)
      if ('response' in seeker) return seeker.response

      const scope = await scopeOf(req, seeker.tenantIDs, tenantScoped)
      if (scope && scope.length === 0) return json({ docs: [], totalDocs: 0 })

      const result = await req.payload.find({
        collection: slugs.savedJobs as CollectionSlug,
        depth: 1,
        limit: SAVED_JOBS_MAX_ITEMS,
        overrideAccess: true,
        sort: '-createdAt',
        where: { and: [{ user: { equals: seeker.userID } }, ...inScope(scope)] },
      })

      return json({
        docs: (result.docs as unknown as Doc[]).map((doc) => ({
          id: doc.id,
          createdAt: doc.createdAt,
          job: doc.job,
          tenant: tenantIDOf(doc.tenant),
        })),
        totalDocs: result.totalDocs,
      })
    },
    method: 'get',
    path: SAVED_JOBS_PATH,
  }
}

export const saveJobEndpoint = (options: SavedJobsEndpointOptions = {}): Endpoint => {
  const slugs = options.slugs ?? DEFAULT_PAYLOAD_JOBS_SLUGS
  const tenantScoped = options.tenantScoped ?? true

  return {
    handler: async (req) => {
      const seeker = seekerOf(req)
      if ('response' in seeker) return seeker.response

      const body = (await req.json?.().catch(() => null)) as null | { jobId?: unknown }
      const jobId = body?.jobId
      if (typeof jobId !== 'string' && typeof jobId !== 'number') return json({ error: 'job_required' }, 400)

      const job = (await req.payload
        .findByID({ collection: slugs.jobs as CollectionSlug, depth: 0, id: jobId, overrideAccess: true })
        .catch(() => null)) as Doc | null
      // Only live jobs can be saved (published and not expired, the rule listings use). Anything
      // else is a 404, like a job that does not exist.
      if (!job || !isLiveJob(job)) return json({ error: 'not_found' }, 404)
      // A job of another site is a 404 too: a seeker saves jobs of the sites they belong to.
      // On a site (site key), only that site's jobs.
      const scope = await scopeOf(req, seeker.tenantIDs, tenantScoped)
      if (scope) {
        const jobTenant = tenantIDOf(job.tenant)
        if (jobTenant === null || !scope.map(String).includes(String(jobTenant))) {
          return json({ error: 'not_found' }, 404)
        }
      }

      const existing = await req.payload.find({
        collection: slugs.savedJobs as CollectionSlug,
        depth: 0,
        limit: 1,
        overrideAccess: true,
        where: { and: [{ user: { equals: seeker.userID } }, { job: { equals: job.id } }] },
      })
      if (existing.docs[0]) return json({ id: existing.docs[0].id, saved: true })

      // The list shows at most SAVED_JOBS_MAX_ITEMS, so saving stops there rather than hiding rows.
      const held = await req.payload.find({
        collection: slugs.savedJobs as CollectionSlug,
        depth: 0,
        limit: 1,
        overrideAccess: true,
        where: { and: [{ user: { equals: seeker.userID } }, ...inScope(scope)] },
      })
      if (held.totalDocs >= SAVED_JOBS_MAX_ITEMS) return json({ error: 'limit_reached' }, 409)

      try {
        const created = await req.payload.create({
          collection: slugs.savedJobs as CollectionSlug,
          // Ids are numeric on this install; the generic collection type cannot say so.
          data: { job: job.id, tenant: tenantIDOf(job.tenant), user: seeker.userID } as never,
          depth: 0,
          overrideAccess: true,
        })

        return json({ id: created.id, saved: true }, 201)
      } catch (error) {
        // A double click or two tabs can race past the check above and hit the unique index on
        // (user, job). The job is saved either way, so answer as the duplicate does.
        const raced = await req.payload.find({
          collection: slugs.savedJobs as CollectionSlug,
          depth: 0,
          limit: 1,
          overrideAccess: true,
          where: { and: [{ user: { equals: seeker.userID } }, { job: { equals: job.id } }] },
        })
        if (raced.docs[0]) return json({ id: raced.docs[0].id, saved: true })

        throw error
      }
    },
    method: 'post',
    path: SAVED_JOBS_PATH,
  }
}

export const unsaveJobEndpoint = (options: SavedJobsEndpointOptions = {}): Endpoint => {
  const slugs = options.slugs ?? DEFAULT_PAYLOAD_JOBS_SLUGS
  const tenantScoped = options.tenantScoped ?? true

  return {
    handler: async (req) => {
      const seeker = seekerOf(req)
      if ('response' in seeker) return seeker.response

      const id = routeParam(req, 'id')
      if (id === null) return json({ error: 'not_found' }, 404)

      // Filtered by user (and by the site's tenant), so another seeker's saved job, or one saved
      // on another site, is a 404.
      const scope = await scopeOf(req, seeker.tenantIDs, tenantScoped)
      if (scope && scope.length === 0) return json({ error: 'not_found' }, 404)

      const result = await req.payload.delete({
        collection: slugs.savedJobs as CollectionSlug,
        overrideAccess: true,
        where: { and: [{ id: { equals: id } }, { user: { equals: seeker.userID } }, ...inScope(scope)] },
      })

      return result.docs.length === 0 ? json({ error: 'not_found' }, 404) : json({ saved: false })
    },
    method: 'delete',
    path: SAVED_JOB_PATH,
  }
}

export const isJobSavedEndpoint = (options: SavedJobsEndpointOptions = {}): Endpoint => {
  const slugs = options.slugs ?? DEFAULT_PAYLOAD_JOBS_SLUGS
  const tenantScoped = options.tenantScoped ?? true

  return {
    handler: async (req) => {
      const user = userOf(req)
      // Guests and non-seekers see an unsaved heart; the button prompts them to sign in.
      if (!user || user.id === undefined || !isSeekerOnly(user)) return json({ saved: false })

      const jobId = routeParam(req, 'jobId')
      if (jobId === null) return json({ saved: false })

      const scope = await scopeOf(req, getUserTenantIDs(user), tenantScoped)
      if (scope && scope.length === 0) return json({ saved: false })

      const result = await req.payload.find({
        collection: slugs.savedJobs as CollectionSlug,
        depth: 0,
        limit: 1,
        overrideAccess: true,
        where: { and: [{ user: { equals: user.id } }, { job: { equals: jobId } }, ...inScope(scope)] },
      })

      return json({ saved: result.docs.length > 0 })
    },
    method: 'get',
    path: SAVED_JOB_IS_SAVED_PATH,
  }
}

export const savedJobsEndpoints = (options: SavedJobsEndpointOptions = {}): Endpoint[] => [
  listSavedJobsEndpoint(options),
  saveJobEndpoint(options),
  unsaveJobEndpoint(options),
  isJobSavedEndpoint(options),
]

/** Adds the saved-jobs endpoints to the collection. */
export const withSavedJobsEndpoints = (
  collection: CollectionConfig,
  options: SavedJobsEndpointOptions = {},
): CollectionConfig => ({
  ...collection,
  endpoints: [
    ...(Array.isArray(collection.endpoints) ? collection.endpoints : []),
    ...savedJobsEndpoints(options),
  ],
})
