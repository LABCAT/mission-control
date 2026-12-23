import type { CollectionSlug, Endpoint, PayloadRequest, Where } from 'payload'

import { getUserTenantIDs, isSeekerOnly, type MissionControlUser } from './access'
import { tenantIDOf } from './catalog'
import { isLiveJob } from './job-status'
import { getSiteKeyHeader, resolveSiteKey } from './site-keys'
import { APPLICATIONS_SLUG } from './collections/applications'

/**
 * `GET /api/applications/mine` (PJ-83): the signed-in seeker's own applications, for "My
 * applications" in /account. Seeker-only data: the user comes from the session and nothing in
 * the request can choose another.
 *
 * Tenancy: with a site key, only that site's tenant (and only if the seeker belongs to it). A key
 * that is sent but unknown sees nothing. Without a key, or with an aggregate one, the seeker's own
 * tenants. Applications made as a guest have no applicant and are never listed.
 *
 * Each row has a `status` derived from the job, since the CMS keeps no employer-set application
 * status: `open` (the job is still live), `closed` (it expired or was ended) or `unavailable` (the
 * job was removed). The application itself is always "sent".
 *
 * Paged (`?page=N`, 50 a page, `totalPages`), newest first. Only what the seeker needs to recognise
 * the application: the job's title and link, and when it was sent. Not the cover message, the
 * phone number or the files.
 */

export const MY_APPLICATIONS_PATH = '/mine'
export const MY_APPLICATIONS_PAGE_SIZE = 50

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const json = (body: unknown, status = 200) =>
  Response.json(body, { headers: { 'cache-control': 'private, no-store' }, status })

export type MyApplicationsOptions = { tenantScoped?: boolean }

const scopeOf = async (
  req: PayloadRequest,
  seekerTenantIDs: (number | string)[],
): Promise<(number | string)[]> => {
  const key = await resolveSiteKey(req)
  if (!key) return getSiteKeyHeader(req) ? [] : seekerTenantIDs
  if (key.isAggregate) return seekerTenantIDs

  return seekerTenantIDs.map(String).includes(String(key.tenantID)) ? [key.tenantID] : []
}

export const myApplicationsEndpoint = (options: MyApplicationsOptions = {}): Endpoint => {
  const tenantScoped = options.tenantScoped ?? true

  return {
    handler: async (req) => {
      const user = (req.user as MissionControlUser | null | undefined) ?? null
      if (!user || user.id === undefined) return json({ error: 'unauthorised' }, 401)
      if (!isSeekerOnly(user)) return json({ error: 'forbidden' }, 403)

      const and: Where[] = [{ applicant: { equals: user.id } }]
      if (tenantScoped) {
        const scope = await scopeOf(req, getUserTenantIDs(user))
        if (scope.length === 0) return json({ docs: [], totalDocs: 0, totalPages: 0 })
        and.push({ tenant: { in: scope } })
      }

      const requested = Number(req.query?.page)
      const result = await req.payload.find({
        collection: APPLICATIONS_SLUG as CollectionSlug,
        depth: 1,
        limit: MY_APPLICATIONS_PAGE_SIZE,
        overrideAccess: true,
        page: Number.isInteger(requested) && requested > 0 ? requested : 1,
        sort: '-createdAt',
        where: { and },
      })

      return json({
        docs: (result.docs as unknown as Doc[]).map((doc) => {
          const job = typeof doc.job === 'object' && doc.job !== null ? (doc.job as Doc) : null

          return {
            id: doc.id,
            createdAt: doc.createdAt,
            job: job
              ? { id: job.id, expiresAt: job.expiresAt ?? null, slug: job.slug ?? null, status: job.status ?? null, title: job.title ?? null }
              : null,
            status: job ? (isLiveJob(job) ? 'open' : 'closed') : 'unavailable',
            tenant: tenantIDOf(doc.tenant),
          }
        }),
        totalDocs: result.totalDocs,
        totalPages: result.totalPages,
      })
    },
    method: 'get',
    path: MY_APPLICATIONS_PATH,
  }
}
