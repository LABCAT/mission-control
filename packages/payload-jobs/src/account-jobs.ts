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
import { fileProblem } from './apply'
import { descriptionToText, parseJobForm, textToDescription } from './job-form'
import { tenantJobFormSettings } from './job-form-settings'
import {
  organisationView,
  pageStateOf,
  parseOrganisationProfile,
  SOCIAL_NETWORKS,
} from './organisation-profile'
import { tenantAllowsEndEarly, tenantAllowsLiveEdit } from './publication'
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

/** A draft is always the employer's to edit; a live job only when the tenant switched `editingNeedsApproval` off (S-042). */
export const jobIsEditable = (status: unknown, allowLiveEdit: boolean): boolean =>
  status === 'draft' || (status === 'published' && allowLiveEdit)

export type AccountJob = {
  actions: ('cancel' | 'end-early' | 'relist')[]
  /** Whether the job form may open it: a draft always, a live job only when the tenant allows it (S-042). */
  editable: boolean
  expiresAt: null | string
  id: ID
  /** The plan of a draft, so the dashboard can offer to pay for it; null for every other status. */
  planId: ID | null
  /** Why a site manager sent the job back (S-116); only on a draft that was rejected. */
  rejectionReason: null | string
  publishedAt: null | string
  status: null | string
  title: null | string
}

/** The slug of the salary band a volunteer job type defaults to (S-029); the importer creates it from the old site's term. */
export const VOLUNTARY_SALARY_BAND_SLUG = 'voluntary'

const str = (value: unknown): null | string => (typeof value === 'string' && value ? value : null)
const amount = (value: unknown): null | number => (typeof value === 'number' ? value : null)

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
  /** The collection a job PDF is stored in (S-034). Null or unset: the PDF endpoints answer 404. */
  documentsSlug?: null | string
  /** The collection an organisation's logo and cover are stored in (S-059). Null or unset: those endpoints answer 404. */
  mediaSlug?: null | string
  slugs?: PayloadJobsCollectionSlugs
}

const JOBS_LIMIT = 200

/** A logo or cover is at most this big, plus multipart overhead. */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024
const IMAGE_BODY_MAX_BYTES = IMAGE_MAX_BYTES + 256 * 1024

/** The image types an owner may upload. No SVG: it can carry script. The bytes are checked, not the name. */
const IMAGE_TYPES: Record<string, { mime: string; matches: (head: Uint8Array) => boolean }> = {
  jpeg: { mime: 'image/jpeg', matches: (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff },
  jpg: { mime: 'image/jpeg', matches: (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff },
  png: { mime: 'image/png', matches: (head) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((byte, index) => head[index] === byte) },
  webp: {
    mime: 'image/webp',
    matches: (head) =>
      [0x52, 0x49, 0x46, 0x46].every((byte, index) => head[index] === byte) &&
      [0x57, 0x45, 0x42, 0x50].every((byte, index) => head[8 + index] === byte),
  },
}

/** Why an uploaded logo or cover is refused, or `null` when it is fine. Reads only the first bytes. */
export const imageProblem = async (file: File, label: string): Promise<null | string> => {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  const type = IMAGE_TYPES[extension]
  if (!type) return `${label} must be a PNG, JPEG or WebP image.`
  if (file.size === 0) return `${label} is empty.`
  if (file.size > IMAGE_MAX_BYTES) return `${label} can be at most 5 MB.`
  if (!type.matches(new Uint8Array(await file.slice(0, 12).arrayBuffer()))) return `${label} is not a valid ${extension.toUpperCase()} image.`

  return null
}

/** A job PDF is at most this big, as for every other document (`DOCUMENT_MAX_BYTES`), plus multipart overhead. */
const PDF_MAX_BYTES = 10 * 1024 * 1024
const PDF_BODY_MAX_BYTES = PDF_MAX_BYTES + 256 * 1024

export const accountJobsEndpoints = ({
  documentsSlug = null,
  mediaSlug = null,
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

  /**
   * The job a signed-in employer may open: their organisation's own job, in this tenant. Else a
   * 404, whatever the reason. `editing` limits it to what the form may save: a draft, or a live
   * job when the tenant lets employers edit one (S-042). Without it any status is returned at
   * depth 2, for the preview.
   */
  const ownJob = async (
    req: PayloadRequest,
    tenant: AccountTenant,
    organisationID: ID,
    { editing }: { editing: boolean },
  ): Promise<Record<string, unknown>> => {
    const id = req.routeParams?.id
    if (typeof id !== 'string' && typeof id !== 'number') throw new AccountAuthError(NOT_FOUND)

    const job = (await req.payload
      .findByID({ collection: slugs.jobs as CollectionSlug, depth: editing ? 1 : 2, disableErrors: true, id, overrideAccess: true, req })
      .catch(() => null)) as null | Record<string, unknown>
    if (
      !job ||
      String(tenantIDOf(job.tenant)) !== String(tenant.id) ||
      String(tenantIDOf(job.organisation)) !== String(organisationID) ||
      (editing && !jobIsEditable(job.status, tenantAllowsLiveEdit(tenant as never)))
    ) {
      throw new AccountAuthError(NOT_FOUND)
    }

    return job
  }

  /** The attached PDF's name when the document is populated; at depth 0 only its id is known. */
  const pdfOf = (job: Record<string, unknown>): null | { filename: null | string } => {
    const file = job.jobDescriptionPdf
    if (file === null || file === undefined) return null

    return { filename: typeof file === 'object' ? str((file as Record<string, unknown>).filename) : null }
  }

  const idsOf = (value: unknown): ID[] =>
    (Array.isArray(value) ? value : []).flatMap((entry) => {
      const id = tenantIDOf(entry)

      return id === null ? [] : [id]
    })

  /**
   * The salary band to store (S-029): the one the employer chose, else, for a volunteer job
   * type, the tenant's `voluntary` band. A band that is not there is left empty rather than
   * guessed; the collection still checks that a chosen band belongs to the tenant.
   */
  const salaryBandFor = async (
    req: PayloadRequest,
    tenant: AccountTenant,
    input: ReturnType<typeof parseJobForm>['input'],
  ): Promise<ID | null> => {
    if (input.salaryBand !== null || input.jobType === null) return input.salaryBand

    const type = (await req.payload
      .findByID({ collection: slugs.jobTypes as CollectionSlug, depth: 0, disableErrors: true, id: input.jobType, overrideAccess: true, req })
      .catch(() => null)) as null | { isVolunteer?: boolean | null; tenant?: unknown }
    if (!type || type.isVolunteer !== true || String(tenantIDOf(type.tenant)) !== String(tenant.id)) return null

    const band = await req.payload.find({
      collection: slugs.salaryBands as CollectionSlug,
      depth: 0,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      req,
      select: { id: true } as never,
      where: { and: [{ tenant: { equals: tenant.id } }, { slug: { equals: VOLUNTARY_SALARY_BAND_SLUG } }] },
    })

    return (band.docs[0] as undefined | { id: ID })?.id ?? null
  }

  /** Categories may be written unless this is a live job on a site that froze them (S-028). A draft is always editable. */
  const categoriesWritable = (job: null | Record<string, unknown>, tenant: AccountTenant): boolean =>
    !job || job.status !== 'published' || tenantJobFormSettings(tenant as never).categoryEditable

  /** What the form shows for a job. No organisation, plan, order or other internals. */
  const formView = (job: Record<string, unknown>, tenant: AccountTenant) => {
    const description = descriptionToText(job.description)

    return {
      // A live job whose site does not let employers change categories shows them read-only (S-028).
      categoriesLocked: !categoriesWritable(job, tenant),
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
      pdf: pdfOf(job),
      salaryBand: tenantIDOf(job.salaryBand),
      status: str(job.status),
      title: str(job.title),
    }
  }

  const invalid = (problems: { field: string; message: string }[], code = 'invalid_job') =>
    accountResponse({ error: { code, message: 'Check the form.', problems } }, 400)

  /**
   * Save the form as the signed-in user. The collection's hooks still run (relations inside the
   * tenant, the status log's actor), but access is decided here: only the listed fields are
   * written, the tenant and organisation are the caller's own, a new job is always a `draft` and an update never touches the status, and
   * an update only reaches an editable job of the caller's organisation (`ownJob`). Access is not left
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
      salaryBand: await salaryBandFor(req, tenant, input),
      title: input.title,
    }
    // A live job on a site that froze categories keeps the ones it was posted with (S-028).
    if (!categoriesWritable(existing, tenant)) delete data.categories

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

      return accountResponse({ job: formView(job as unknown as Record<string, unknown>, tenant) }, existing ? 200 : 201)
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

  /** The organisation as the form shows it, with its logo and cover read so the page can show them. */
  const viewOf = async (req: PayloadRequest, organisation: Record<string, unknown> & { id: ID }, tenant: AccountTenant) => {
    const populated: Record<string, unknown> = { ...organisation }
    for (const kind of ['logo', 'cover'] as const) {
      const id = tenantIDOf(organisation[kind])
      if (id === null || !mediaSlug || !req.payload.collections[mediaSlug as CollectionSlug]) {
        populated[kind] = null
        continue
      }
      populated[kind] = await req.payload
        .findByID({ collection: mediaSlug as CollectionSlug, depth: 0, disableErrors: true, id, overrideAccess: true, req })
        .catch(() => null)
    }

    return organisationView(populated, pageStateOf(organisation, { needsApproval: needsApproval(tenant) }))
  }

  /**
   * The organisation's logo and cover (S-059). Only the owner, only their own organisation. The
   * file is stored as the tenant's own media and owned by that organisation (PJ-135), so no other
   * employer can replace or delete it; the owner is set here and again by the media collection's
   * own hook. The request names no organisation, tenant or id.
   */
  const imageEndpoints = (['logo', 'cover'] as const).flatMap((kind): Endpoint[] => {
    const label = kind === 'logo' ? 'The logo' : 'The cover image'
    const mediaExists = (req: PayloadRequest): string => {
      if (!mediaSlug || !req.payload.collections[mediaSlug as CollectionSlug]) throw new AccountAuthError(NOT_FOUND)

      return mediaSlug
    }

    return [
      endpoint(
        `organisation/${kind}`,
        async ({ req, tenant, user }) => {
          const media = mediaExists(req)
          const current = await ownOrganisationDoc({ req, slugs, tenant, user })
          assertOwner(user)

          const declared = req.headers.get('content-length')?.trim()
          if (!declared || !/^\d+$/.test(declared) || Number(declared) > IMAGE_BODY_MAX_BYTES) {
            return invalid([{ field: kind, message: `${label} can be at most 5 MB.` }], 'invalid_organisation')
          }
          let form: FormData
          try {
            form = await (req as unknown as Request).formData()
          } catch {
            throw new AccountAuthError(ERRORS.invalidBody)
          }
          const file = form.get(kind)
          if (!(file instanceof File)) return invalid([{ field: kind, message: `Attach ${kind === 'logo' ? 'a logo' : 'a cover image'}.` }], 'invalid_organisation')
          const problem = await imageProblem(file, label)
          if (problem) return invalid([{ field: kind, message: problem }], 'invalid_organisation')

          const system = await createPayloadRequest({ payload: req.payload, user: user as never })
          const extension = file.name.split('.').pop()!.toLowerCase()
          const name = file.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || `${kind}.${extension}`
          let image: { id: ID }
          try {
            image = (await req.payload.create({
              collection: media as CollectionSlug,
              data: { alt: `${str(current.name) ?? 'Organisation'} ${kind}`, organisation: current.id, tenant: tenant.id } as never,
              depth: 0,
              file: { data: Buffer.from(await file.arrayBuffer()), mimetype: IMAGE_TYPES[extension]!.mime, name, size: file.size },
              overrideAccess: true,
              req: system,
              user: user as never,
            })) as unknown as { id: ID }
          } catch (error) {
            if ((error as { name?: string })?.name === 'ValidationError') {
              return invalid([{ field: kind, message: `${label} is not a valid image.` }], 'invalid_organisation')
            }

            throw error
          }
          try {
            const updated = (await req.payload.update({
              collection: slugs.organisations as CollectionSlug,
              data: { [kind]: image.id } as never,
              depth: 0,
              id: current.id,
              overrideAccess: true,
              req: system,
              user: user as never,
            })) as unknown as Record<string, unknown> & { id: ID }
            await dropOwnImage(req, system, media, tenantIDOf(current[kind]), current.id)

            return { organisation: await viewOf(req, updated, tenant) }
          } catch (error) {
            // Nothing half-stored: the file goes if the organisation could not be updated.
            await req.payload.delete({ collection: media as CollectionSlug, id: image.id, overrideAccess: true, req: system }).catch(() => null)
            throw error
          }
        },
        'post',
      ),
      endpoint(
        `organisation/${kind}`,
        async ({ req, tenant, user }) => {
          const media = mediaExists(req)
          const current = await ownOrganisationDoc({ req, slugs, tenant, user })
          assertOwner(user)

          const system = await createPayloadRequest({ payload: req.payload, user: user as never })
          const updated = (await req.payload.update({
            collection: slugs.organisations as CollectionSlug,
            data: { [kind]: null } as never,
            depth: 0,
            id: current.id,
            overrideAccess: true,
            req: system,
            user: user as never,
          })) as unknown as Record<string, unknown> & { id: ID }
          await dropOwnImage(req, system, media, tenantIDOf(current[kind]), current.id)

          return { organisation: await viewOf(req, updated, tenant) }
        },
        'delete',
      ),
    ]
  })

  /** Delete a replaced image, but only a file this organisation owns: a staff or older file stays. */
  const dropOwnImage = async (req: PayloadRequest, system: PayloadRequest, media: string, previous: ID | null, organisationID: ID): Promise<void> => {
    if (previous === null) return
    const file = (await req.payload
      .findByID({ collection: media as CollectionSlug, depth: 0, disableErrors: true, id: previous, overrideAccess: true, req: system })
      .catch(() => null)) as null | Record<string, unknown>
    if (!file || String(tenantIDOf(file.organisation)) !== String(organisationID)) return
    await req.payload.delete({ collection: media as CollectionSlug, id: previous, overrideAccess: true, req: system }).catch(() => null)
  }

  return [
    endpoint('jobs', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })
      const allowEndEarly = tenantAllowsEndEarly(tenant as never)
      const allowLiveEdit = tenantAllowsLiveEdit(tenant as never)
      const result = await req.payload.find({
        collection: slugs.jobs as CollectionSlug,
        depth: 0,
        limit: JOBS_LIMIT,
        overrideAccess: true,
        req,
        select: { expiresAt: true, plan: true, publishedAt: true, rejectionReason: true, status: true, title: true } as never,
        sort: '-updatedAt',
        where: { and: [{ tenant: { equals: tenant.id } }, { organisation: { equals: organisation.id } }] },
      })

      const jobs: AccountJob[] = (result.docs as unknown as Record<string, unknown>[]).map((job) => ({
        actions: jobActionsFor(job.status, allowEndEarly),
        editable: jobIsEditable(job.status, allowLiveEdit),
        expiresAt: str(job.expiresAt),
        id: job.id as ID,
        planId: job.status === 'draft' ? tenantIDOf(job.plan) : null,
        publishedAt: str(job.publishedAt),
        rejectionReason: job.status === 'draft' ? str(job.rejectionReason) : null,
        status: str(job.status),
        title: str(job.title),
      }))

      return { jobs, organisation, truncated: result.totalDocs > jobs.length }
    }),
    // The job form (PJ-82, S-026): read a draft to resume it, create one, save one.
    endpoint('jobs/:id', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })

      return { job: formView(await ownJob(req, tenant, organisation.id, { editing: true }), tenant) }
    }),
    endpoint(
      'jobs',
      async ({ req, tenant, user }) => {
        const organisation = await ownOrganisation({ req, slugs, tenant, user })
        const { input, problems } = parseJobForm(await readBody(req), tenantJobFormSettings(tenant as never))
        if (problems.length > 0) return invalid(problems)

        return save({ existing: null, input, organisation, req, tenant, user })
      },
      'post',
    ),
    endpoint(
      'jobs/:id',
      async ({ req, tenant, user }) => {
        const organisation = await ownOrganisation({ req, slugs, tenant, user })
        const existing = await ownJob(req, tenant, organisation.id, { editing: true })
        // A live job whose categories are frozen needs none posted (S-028).
        const settings = tenantJobFormSettings(tenant as never)
        const { input, problems } = parseJobForm(await readBody(req), {
          requireCategory: settings.requireCategory && categoriesWritable(existing, tenant),
        })
        if (problems.length > 0) return invalid(problems)

        return save({ existing, input, organisation, req, tenant, user })
      },
      'post',
    ),
    // The preview (S-035): the job as the public page would show it, for the owner's own job in
    // any status. A read, so a view-as session may open it. Only what the page renders is sent.
    endpoint('jobs/:id/preview', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisationDoc({ req, slugs, tenant, user })
      const job = await ownJob(req, tenant, organisation.id, { editing: false })
      const populatedOrganisation = job.organisation as Record<string, unknown> | null
      const named = (value: unknown) =>
        value && typeof value === 'object'
          ? { id: (value as { id?: ID }).id, name: str((value as Record<string, unknown>).name), slug: str((value as Record<string, unknown>).slug) }
          : null
      const refs = (value: unknown) => (Array.isArray(value) ? value : []).flatMap((entry) => (named(entry) ? [named(entry)] : []))
      const pdf = job.jobDescriptionPdf as Record<string, unknown> | null

      return {
        job: {
          applyOnline: job.applyOnline !== false,
          categories: refs(job.categories),
          companyName: str(job.companyName),
          description: job.description ?? null,
          displayedSalary: str(job.displayedSalary),
          expiresAt: str(job.expiresAt),
          howToApply: str(job.howToApply),
          id: job.id as ID,
          jobDescriptionPdf: pdf && typeof pdf === 'object' ? { filename: str(pdf.filename), url: str(pdf.url) } : null,
          jobType: named(job.jobType),
          location: refs(job.location),
          locationDetails: str(job.locationDetails),
          organisation: {
            name: str(populatedOrganisation?.name) ?? organisation.name,
            slug: str(populatedOrganisation?.slug),
          },
          publishedAt: str(job.publishedAt),
          salaryBand: named(job.salaryBand),
          slug: str(job.slug),
          status: str(job.status),
          title: str(job.title),
        },
      }
    }),
    // The job's PDF (S-034): attach or replace one on a draft, or remove it. Only while the job is
    // being created: a live job's file does not change here. Stored as the tenant's own document.
    endpoint(
      'jobs/:id/pdf',
      async ({ req, tenant, user }) => {
        if (!documentsSlug || !req.payload.collections[documentsSlug as CollectionSlug]) throw new AccountAuthError(NOT_FOUND)
        const organisation = await ownOrganisation({ req, slugs, tenant, user })
        const job = await ownJob(req, tenant, organisation.id, { editing: true })
        if (job.status !== 'draft') throw new AccountAuthError(NOT_FOUND)

        // Cheap checks first: the declared size, before the body is read.
        const declared = req.headers.get('content-length')?.trim()
        if (!declared || !/^\d+$/.test(declared) || Number(declared) > PDF_BODY_MAX_BYTES) {
          return invalid([{ field: 'pdf', message: 'The PDF can be at most 10 MB.' }])
        }
        let form: FormData
        try {
          form = await (req as unknown as Request).formData()
        } catch {
          throw new AccountAuthError(ERRORS.invalidBody)
        }
        const file = form.get('pdf')
        if (!(file instanceof File) || file.name.split('.').pop()?.toLowerCase() !== 'pdf') {
          return invalid([{ field: 'pdf', message: 'Attach a PDF file.' }])
        }
        const problem = await fileProblem(file, 'The file')
        if (problem) return invalid([{ field: 'pdf', message: problem }])

        const system = await createPayloadRequest({ payload: req.payload, user: user as never })
        const name = file.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'job-description.pdf'
        let document: { id: ID }
        try {
          document = (await req.payload.create({
            collection: documentsSlug as CollectionSlug,
            data: { tenant: tenant.id, title: name } as never,
            depth: 0,
            file: { data: Buffer.from(await file.arrayBuffer()), mimetype: 'application/pdf', name, size: file.size },
            overrideAccess: true,
            req: system,
            user: user as never,
          })) as unknown as { id: ID }
        } catch (error) {
          // Payload checks the bytes as well (a PDF with no valid structure): the file is the problem, not the server.
          if ((error as { name?: string })?.name === 'ValidationError') {
            return invalid([{ field: 'pdf', message: 'This file is not a valid PDF.' }])
          }

          throw error
        }
        try {
          const updated = await req.payload.update({
            collection: slugs.jobs as CollectionSlug,
            data: { jobDescriptionPdf: document.id } as never,
            depth: 1,
            id: job.id as ID,
            overrideAccess: true,
            req: system,
            user: user as never,
          })
          const previous = tenantIDOf(job.jobDescriptionPdf)
          if (previous !== null) {
            await req.payload.delete({ collection: documentsSlug as CollectionSlug, id: previous, overrideAccess: true, req: system }).catch(() => null)
          }

          return { job: formView(updated as unknown as Record<string, unknown>, tenant) }
        } catch (error) {
          // Nothing half-stored: the file goes if the job could not be updated.
          await req.payload.delete({ collection: documentsSlug as CollectionSlug, id: document.id, overrideAccess: true, req: system }).catch(() => null)
          throw error
        }
      },
      'post',
    ),
    endpoint(
      'jobs/:id/pdf',
      async ({ req, tenant, user }) => {
        if (!documentsSlug || !req.payload.collections[documentsSlug as CollectionSlug]) throw new AccountAuthError(NOT_FOUND)
        const organisation = await ownOrganisation({ req, slugs, tenant, user })
        const job = await ownJob(req, tenant, organisation.id, { editing: true })
        if (job.status !== 'draft') throw new AccountAuthError(NOT_FOUND)

        const system = await createPayloadRequest({ payload: req.payload, user: user as never })
        const previous = tenantIDOf(job.jobDescriptionPdf)
        const updated = await req.payload.update({
          collection: slugs.jobs as CollectionSlug,
          data: { jobDescriptionPdf: null } as never,
          depth: 1,
          id: job.id as ID,
          overrideAccess: true,
          req: system,
          user: user as never,
        })
        if (previous !== null) {
          await req.payload.delete({ collection: documentsSlug as CollectionSlug, id: previous, overrideAccess: true, req: system }).catch(() => null)
        }

        return { job: formView(updated as unknown as Record<string, unknown>, tenant) }
      },
      'delete',
    ),
    // The organisation profile and billing email (S-059, S-068, S-065). The owner only: a member
    // can read the jobs, but the profile, the invoice address and the public page are the owner's.
    endpoint('organisation', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisationDoc({ req, slugs, tenant, user })
      assertOwner(user)

      return {
        options: { sizes: organisationSizeOptions, types: organisationTypeOptions },
        organisation: await viewOf(req, organisation, tenant),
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
            organisation: await viewOf(req, updated, tenant),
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
    ...imageEndpoints,
    // The history is the member's view: no staff-only fields, whoever asks.
    endpoint('history', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })

      return organisationHistory({ includeStaffFields: false, organisation: organisation.id, payload: req.payload, req, slugs })
    }),
    // One of the organisation's orders, which the history links to (S-069). The member's view: the
    // money, the status and the jobs it pays for; never the staff log or the invoice-sync references.
    endpoint('orders/:id', async ({ req, tenant, user }) => {
      const organisation = await ownOrganisation({ req, slugs, tenant, user })
      const id = req.routeParams?.id
      if (typeof id !== 'string' && typeof id !== 'number') throw new AccountAuthError(NOT_FOUND)

      const order = (await req.payload
        .findByID({ collection: slugs.orders as CollectionSlug, depth: 0, disableErrors: true, id, overrideAccess: true, req })
        .catch(() => null)) as null | Record<string, unknown>
      if (
        !order ||
        String(tenantIDOf(order.tenant)) !== String(tenant.id) ||
        String(tenantIDOf(order.organisation)) !== String(organisation.id)
      ) {
        throw new AccountAuthError(NOT_FOUND)
      }

      const jobIDs = (Array.isArray(order.jobs) ? order.jobs : []).flatMap((entry) => {
        const jobID = tenantIDOf(entry)

        return jobID === null ? [] : [jobID]
      })
      const jobs = jobIDs.length
        ? ((
            await req.payload.find({
              collection: slugs.jobs as CollectionSlug,
              depth: 0,
              overrideAccess: true,
              pagination: false,
              req,
              where: { and: [{ id: { in: jobIDs } }, { organisation: { equals: organisation.id } }] },
            })
          ).docs as unknown as Record<string, unknown>[])
        : []
      return {
        order: {
          couponCode: str(order.couponCode),
          createdAt: str(order.createdAt),
          currency: str(order.currency),
          discount: amount(order.discount),
          id: order.id as ID,
          jobs: jobs.map((job) => ({ id: job.id as ID, status: str(job.status), title: str(job.title) })),
          paymentMethod: str(order.paymentMethod),
          status: str(order.status),
          subtotal: amount(order.subtotal),
          tax: amount(order.tax),
          total: amount(order.total),
        },
      }
    }),
  ]
}
