import type { CollectionSlug, Endpoint, PayloadRequest } from 'payload'

import {
  AccountAuthError,
  accountResponse,
  resolveAccountTenant,
  resolveAccountUser,
  type AccountAuthOptions,
  type AccountTenant,
  type RawUser,
} from './account-auth'
import { getUserOrganisationID, hasTenantRole } from './access'
import { tenantIDOf } from './catalog'
import { organisationHistory } from './credits'
import { tenantAllowsEndEarly } from './publication'
import { DEFAULT_PAYLOAD_JOBS_SLUGS, type PayloadJobsCollectionSlugs } from './slugs'

/**
 * What the signed-in employer sees on /account (PJ-82): their organisation, its jobs and its
 * history. Tenant isolation is the whole point, so these are the rules:
 *
 * - the site key decides the tenant (`resolveAccountTenant`), never a request parameter;
 * - the caller must be a member of that tenant with the `employer` role (re-read from the
 *   database on every request, see `resolveAccountUser`);
 * - the organisation is the one on the caller's own user record, and it must belong to the
 *   tenant. An organisation of another tenant is answered with 404, as is a user without one,
 *   so nothing says whether an organisation exists;
 * - jobs are always queried with BOTH `tenant` and `organisation`, so a stray row cannot leak
 *   through one filter alone. The queries use `overrideAccess` only because these filters are
 *   the access rule, and no id comes from the request.
 *
 * Staff and super admins do not use this endpoint: they have the admin panel.
 */

type ID = number | string

const NOT_FOUND = { code: 'not_found', message: 'Not found.', status: 404 } as const
const NOT_EMPLOYER = { code: 'forbidden', message: 'Only employers can use this.', status: 403 } as const

/** The actions a job may offer, from its status. The CMS (PJ-33) still decides when one is posted. */
export const jobActionsFor = (status: unknown, allowEndEarly: boolean): ('cancel' | 'end-early' | 'relist')[] => {
  if (status === 'published') return allowEndEarly ? ['end-early'] : []
  if (status === 'draft' || status === 'pending' || status === 'waiting_for_purchase') return ['cancel']
  if (status === 'expired') return ['relist']

  return []
}

export type AccountJob = {
  actions: ('cancel' | 'end-early' | 'relist')[]
  expiresAt: null | string
  id: ID
  /** The plan of a draft, so the dashboard can offer to pay for it; null for every other status. */
  planId: ID | null
  publishedAt: null | string
  status: null | string
  title: null | string
}

const str = (value: unknown): null | string => (typeof value === 'string' && value ? value : null)

/** The caller's organisation, checked against the tenant. Throws a 404 for anything else. */
const ownOrganisation = async ({
  req,
  slugs,
  tenant,
  user,
}: {
  req: PayloadRequest
  slugs: PayloadJobsCollectionSlugs
  tenant: AccountTenant
  user: RawUser
}): Promise<{ id: ID; name: null | string }> => {
  if (!hasTenantRole(user, tenant.id, ['employer'])) throw new AccountAuthError(NOT_EMPLOYER)

  const id = getUserOrganisationID(user)
  if (id === null) throw new AccountAuthError(NOT_FOUND)

  const organisation = (await req.payload.findByID({
    collection: slugs.organisations as CollectionSlug,
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as null | { id: ID; name?: unknown; tenant?: unknown }

  const organisationTenant = tenantIDOf(organisation?.tenant)
  if (!organisation || organisationTenant === null || String(organisationTenant) !== String(tenant.id)) {
    throw new AccountAuthError(NOT_FOUND)
  }

  return { id: organisation.id, name: str(organisation.name) }
}

export type AccountJobsEndpointOptions = Pick<AccountAuthOptions, 'tenantsSlug' | 'usersSlug'> & {
  slugs?: PayloadJobsCollectionSlugs
}

const JOBS_LIMIT = 200

export const accountJobsEndpoints = ({
  slugs = DEFAULT_PAYLOAD_JOBS_SLUGS,
  tenantsSlug = 'tenants',
  usersSlug = 'users',
}: AccountJobsEndpointOptions = {}): Endpoint[] => {
  const endpoint = (
    path: string,
    run: (args: { req: PayloadRequest; tenant: AccountTenant; user: RawUser }) => Promise<unknown>,
  ): Endpoint => ({
    handler: async (req) => {
      try {
        const tenant = await resolveAccountTenant(req, { tenantsSlug })
        const user = await resolveAccountUser(req, tenant, { usersSlug })
        if (!user) throw new AccountAuthError({ code: 'not_authenticated', message: 'Not signed in.', status: 401 })

        return accountResponse(await run({ req, tenant, user }))
      } catch (error) {
        if (error instanceof AccountAuthError) {
          return accountResponse({ error: { code: error.code, message: error.message } }, error.status, error.headers)
        }
        req.payload.logger.error({ err: error, msg: `account: ${path} failed` })

        return accountResponse({ error: { code: 'server_error', message: 'Something went wrong.' } }, 500)
      }
    },
    method: 'get',
    path: `/:slug/account/${path}`,
  })

  return [
    endpoint('jobs', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })
      const allowEndEarly = tenantAllowsEndEarly(tenant as never)
      const result = await req.payload.find({
        collection: slugs.jobs as CollectionSlug,
        depth: 0,
        limit: JOBS_LIMIT,
        overrideAccess: true,
        req,
        select: { expiresAt: true, plan: true, publishedAt: true, status: true, title: true } as never,
        sort: '-updatedAt',
        where: { and: [{ tenant: { equals: tenant.id } }, { organisation: { equals: organisation.id } }] },
      })

      const jobs: AccountJob[] = (result.docs as unknown as Record<string, unknown>[]).map((job) => ({
        actions: jobActionsFor(job.status, allowEndEarly),
        expiresAt: str(job.expiresAt),
        id: job.id as ID,
        planId: job.status === 'draft' ? tenantIDOf(job.plan) : null,
        publishedAt: str(job.publishedAt),
        status: str(job.status),
        title: str(job.title),
      }))

      return { jobs, organisation, truncated: result.totalDocs > jobs.length }
    }),
    // The history is the member's view: no staff-only fields, whoever asks.
    endpoint('history', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })

      return organisationHistory({ includeStaffFields: false, organisation: organisation.id, payload: req.payload, req, slugs })
    }),
  ]
}
