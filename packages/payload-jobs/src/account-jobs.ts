import { createPayloadRequest, Forbidden, type CollectionSlug, type Endpoint, type PayloadRequest } from 'payload'

import {
  AccountAuthError,
  accountResponse,
  ERRORS,
  readBody,
  resolveAccountTenant,
  resolveAccountUser,
  type AccountAuthOptions,
  type AccountTenant,
  type RawUser,
} from './account-auth'
import { getUserOrganisationID, hasTenantRole } from './access'
import { tenantIDOf } from './catalog'
import {
  ORGANISATION_PAGES_NEED_APPROVAL,
  organisationSizeOptions,
  organisationTypeOptions,
} from './collections/organisations'
import { organisationHistory } from './credits'
import { descriptionToText, parseJobForm, textToDescription } from './job-form'
import {
  organisationView,
  pageStateOf,
  parseOrganisationProfile,
  SOCIAL_NETWORKS,
} from './organisation-profile'
import { tenantAllowsEndEarly } from './publication'
import { DEFAULT_PAYLOAD_JOBS_SLUGS, type PayloadJobsCollectionSlugs } from './slugs'
import { assertNotViewingAs } from './view-as'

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

/** The caller's organisation record, checked against the tenant. Throws a 404 for anything else. */
const ownOrganisationDoc = async ({
  req,
  slugs,
  tenant,
  user,
}: {
  req: PayloadRequest
  slugs: PayloadJobsCollectionSlugs
  tenant: AccountTenant
  user: RawUser
}): Promise<Record<string, unknown> & { id: ID }> => {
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
  })) as unknown as null | (Record<string, unknown> & { id: ID })

  const organisationTenant = tenantIDOf(organisation?.tenant)
  if (!organisation || organisationTenant === null || String(organisationTenant) !== String(tenant.id)) {
    throw new AccountAuthError(NOT_FOUND)
  }

  return organisation
}

/** The caller's organisation, checked against the tenant. Throws a 404 for anything else. */
const ownOrganisation = async (args: Parameters<typeof ownOrganisationDoc>[0]): Promise<{ id: ID; name: null | string }> => {
  const organisation = await ownOrganisationDoc(args)

  return { id: organisation.id, name: str(organisation.name) }
}

const NOT_OWNER = { code: 'forbidden', message: 'Only the organisation owner can do this.', status: 403 } as const

/** The organisation's profile is the owner's, as the team is. The role is re-read with the user on every request. */
const assertOwner = (user: RawUser): void => {
  if ((user as { organisationRole?: null | string }).organisationRole !== 'owner') throw new AccountAuthError(NOT_OWNER)
}

/** Whether this tenant's organisation pages wait for a site manager (the legacy default: yes). */
const needsApproval = (tenant: AccountTenant): boolean =>
  (tenant as unknown as Record<string, unknown>)[ORGANISATION_PAGES_NEED_APPROVAL] !== false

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
    method: Endpoint['method'] = 'get',
  ): Endpoint => ({
    handler: async (req) => {
      try {
        const tenant = await resolveAccountTenant(req, { tenantsSlug })
        const user = await resolveAccountUser(req, tenant, { usersSlug })
        if (!user) throw new AccountAuthError({ code: 'not_authenticated', message: 'Not signed in.', status: 401 })

        // A view-as session reads the dashboard but never saves a job. Before the body is read.
        if (method !== 'get') await assertNotViewingAs(req, `account.${path}`)

        const result = await run({ req, tenant, user })

        return result instanceof Response ? result : accountResponse(result)
      } catch (error) {
        if (error instanceof AccountAuthError) {
          return accountResponse({ error: { code: error.code, message: error.message } }, error.status, error.headers)
        }
        // assertNotViewingAs throws Payload's Forbidden.
        if (error instanceof Forbidden) {
          return accountResponse(
            { error: { code: ERRORS.viewAsBlocked.code, message: ERRORS.viewAsBlocked.message } },
            ERRORS.viewAsBlocked.status,
          )
        }
        req.payload.logger.error({ err: error, msg: `account: ${path} failed` })

        return accountResponse({ error: { code: 'server_error', message: 'Something went wrong.' } }, 500)
      }
    },
    method,
    path: `/:slug/account/${path}`,
  })

  /** The job a signed-in employer may edit: their organisation's own draft, in this tenant. Else a 404. */
  const ownDraft = async (
    req: PayloadRequest,
    tenant: AccountTenant,
    organisationID: ID,
  ): Promise<Record<string, unknown>> => {
    const id = req.routeParams?.id
    if (typeof id !== 'string' && typeof id !== 'number') throw new AccountAuthError(NOT_FOUND)

    const job = (await req.payload
      .findByID({ collection: slugs.jobs as CollectionSlug, depth: 0, disableErrors: true, id, overrideAccess: true, req })
      .catch(() => null)) as null | Record<string, unknown>
    if (
      !job ||
      job.status !== 'draft' ||
      String(tenantIDOf(job.tenant)) !== String(tenant.id) ||
      String(tenantIDOf(job.organisation)) !== String(organisationID)
    ) {
      throw new AccountAuthError(NOT_FOUND)
    }

    return job
  }

  const idsOf = (value: unknown): ID[] =>
    (Array.isArray(value) ? value : []).flatMap((entry) => {
      const id = tenantIDOf(entry)

      return id === null ? [] : [id]
    })

  /** What the form shows for a job. No organisation, plan, order or other internals. */
  const formView = (job: Record<string, unknown>) => {
    const description = descriptionToText(job.description)

    return {
      applicationsRecipient: str(job.applicationsRecipient),
      applyOnline: job.applyOnline !== false,
      categories: idsOf(job.categories),
      companyName: str(job.companyName),
      companyUrl: str(job.companyUrl),
      description: description.text,
      descriptionPlain: description.plain,
      displayedSalary: str(job.displayedSalary),
      howToApply: str(job.howToApply),
      id: job.id as ID,
      jobType: tenantIDOf(job.jobType),
      location: idsOf(job.location),
      locationDetails: str(job.locationDetails),
      status: str(job.status),
      title: str(job.title),
    }
  }

  const invalid = (problems: { field: string; message: string }[], code = 'invalid_job') =>
    accountResponse({ error: { code, message: 'Check the form.', problems } }, 400)

  /**
   * Save the form as the signed-in user. The collection's hooks still run (relations inside the
   * tenant, the status log's actor), but access is decided here: only the listed fields are
   * written, the tenant and organisation are the caller's own, the status is always `draft`, and
   * an update only reaches a draft of the caller's organisation (`ownDraft`). Access is not left
   * to the collection because an employer cannot read the taxonomies it validates against.
   */
  const save = async ({
    existing,
    input,
    organisation,
    req,
    tenant,
    user,
  }: {
    existing: null | Record<string, unknown>
    input: ReturnType<typeof parseJobForm>['input']
    organisation: { id: ID }
    req: PayloadRequest
    tenant: AccountTenant
    user: RawUser
  }): Promise<Response> => {
    const data: Record<string, unknown> = {
      applicationsRecipient: input.applicationsRecipient,
      applyOnline: input.applyOnline,
      categories: input.categories,
      companyName: input.companyName,
      companyUrl: input.companyUrl,
      displayedSalary: input.displayedSalary,
      howToApply: input.howToApply,
      jobType: input.jobType,
      location: input.location,
      locationDetails: input.locationDetails,
      title: input.title,
    }

    // The description is only written when the person changed it, so a formatted description a
    // site manager wrote survives an edit of the title.
    // Rich text only where the host gave the collection an editor: read it off the field.
    const rich = (
      req.payload.collections[slugs.jobs as CollectionSlug]?.config.flattenedFields as { name?: string; type?: string }[] | undefined
    )?.some((field) => field.name === 'description' && field.type === 'richText')
    const current = existing ? descriptionToText(existing.description) : { plain: true, text: '' }
    if (!existing || input.description !== current.text) {
      data.description = rich ? (input.description ? textToDescription(input.description) : null) : input.description
    }

    const system = await createPayloadRequest({ payload: req.payload, user: user as never })
    try {
      const job = existing
        ? await req.payload.update({
            collection: slugs.jobs as CollectionSlug,
            data: data as never,
            depth: 0,
            id: existing.id as ID,
            overrideAccess: true,
            req: system,
            user: user as never,
          })
        : await req.payload.create({
            collection: slugs.jobs as CollectionSlug,
            data: { ...data, organisation: organisation.id, status: 'draft', tenant: tenant.id } as never,
            depth: 0,
            overrideAccess: true,
            req: system,
            user: user as never,
          })

      return accountResponse({ job: formView(job as unknown as Record<string, unknown>) }, existing ? 200 : 201)
    } catch (error) {
      // A refusal from the collection's validation or tenancy rules, such as a category of
      // another site: say which field when it says, never echo the message of anything else.
      const fields = (error as { data?: { errors?: { path?: string }[] } })?.data?.errors
      if ((error as { name?: string })?.name === 'ValidationError' && Array.isArray(fields)) {
        return invalid(fields.map((entry) => ({ field: String(entry.path ?? 'job'), message: 'This value is not allowed.' })))
      }
      if ((error as { status?: number })?.status === 403) throw new AccountAuthError(NOT_EMPLOYER)

      throw error
    }
  }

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
    // The job form (PJ-82, S-026): read a draft to resume it, create one, save one.
    endpoint('jobs/:id', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })

      return { job: formView(await ownDraft(req, tenant, organisation.id)) }
    }),
    endpoint(
      'jobs',
      async ({ req, tenant, user }) => {
        const organisation = await ownOrganisation({ req, slugs, tenant, user })
        const { input, problems } = parseJobForm(await readBody(req))
        if (problems.length > 0) return invalid(problems)

        return save({ existing: null, input, organisation, req, tenant, user })
      },
      'post',
    ),
    endpoint(
      'jobs/:id',
      async ({ req, tenant, user }) => {
        const organisation = await ownOrganisation({ req, slugs, tenant, user })
        const existing = await ownDraft(req, tenant, organisation.id)
        const { input, problems } = parseJobForm(await readBody(req))
        if (problems.length > 0) return invalid(problems)

        return save({ existing, input, organisation, req, tenant, user })
      },
      'post',
    ),
    // The organisation profile and billing email (S-059, S-068, S-065). The owner only: a member
    // can read the jobs, but the profile, the invoice address and the public page are the owner's.
    endpoint('organisation', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisationDoc({ req, slugs, tenant, user })
      assertOwner(user)

      return {
        options: { sizes: organisationSizeOptions, types: organisationTypeOptions },
        organisation: organisationView(organisation, pageStateOf(organisation, { needsApproval: needsApproval(tenant) })),
      }
    }),
    endpoint(
      'organisation',
      async ({ req, tenant, user }) => {
        const current = await ownOrganisationDoc({ req, slugs, tenant, user })
        assertOwner(user)
        const { input, problems } = parseOrganisationProfile(await readBody(req))
        if (problems.length > 0) return invalid(problems, 'invalid_organisation')

        // Only these fields are written, to the caller's own organisation: no id, tenant, slug
        // or approval switch comes from the request. `overrideAccess` is needed because the
        // billing email is a tenant admin's field in the admin panel; this list is the rule.
        const data: Record<string, unknown> = {
          about: input.about,
          billingEmail: input.billingEmail,
          name: input.name,
          phone: input.phone,
          size: input.size,
          socials: Object.fromEntries(SOCIAL_NETWORKS.map((network) => [network, input.socials[network]])),
          type: input.type,
          website: input.website,
        }
        // A request is only ever made here, never withdrawn, and not repeated once made or live.
        // "Live" is what the site shows, not the bare switch: a page switched on but still
        // waiting for approval can be asked for. The collection's hook tells the site manager
        // when it flips.
        if (
          input.requestPublicPage &&
          current.listingRequested !== true &&
          pageStateOf(current, { needsApproval: needsApproval(tenant) }) !== 'live'
        ) {
          data.listingRequested = true
        }

        const system = await createPayloadRequest({ payload: req.payload, user: user as never })
        try {
          const updated = (await req.payload.update({
            collection: slugs.organisations as CollectionSlug,
            data: data as never,
            depth: 0,
            id: current.id,
            overrideAccess: true,
            req: system,
            user: user as never,
          })) as unknown as Record<string, unknown> & { id: ID }

          return {
            organisation: organisationView(updated, pageStateOf(updated, { needsApproval: needsApproval(tenant) })),
          }
        } catch (error) {
          const fields = (error as { data?: { errors?: { path?: string }[] } })?.data?.errors
          if ((error as { name?: string })?.name === 'ValidationError' && Array.isArray(fields)) {
            return invalid(
              fields.map((entry) => ({ field: String(entry.path ?? 'organisation'), message: 'This value is not allowed.' })),
              'invalid_organisation',
            )
          }

          throw error
        }
      },
      'post',
    ),
    // The history is the member's view: no staff-only fields, whoever asks.
    endpoint('history', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })

      return organisationHistory({ includeStaffFields: false, organisation: organisation.id, payload: req.payload, req, slugs })
    }),
  ]
}
