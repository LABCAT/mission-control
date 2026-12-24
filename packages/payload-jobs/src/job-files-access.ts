import type { AccessResult, CollectionSlug, PayloadRequest, Where } from 'payload'

import { getUserTenantIDs, getUserTenantIDsByRole, isSuperAdmin, type MissionControlUser } from './access'
import { getSiteKeyHeader, resolveSiteKey } from './site-keys'
import { DEFAULT_PAYLOAD_JOBS_SLUGS } from './slugs'

/**
 * Who may read a job's PDF (S-034). Documents are private to the tenant's members, but a job
 * page links its PDF to anyone, so a site key may read exactly the documents that a job it can
 * itself read (published or expired, in the key's tenant) has attached. Everything else in
 * `documents` stays private: a draft's file, a cancelled job's file, an unattached upload, and
 * another tenant's files. The rule is the jobs collection's own read access, not a copy of it.
 *
 * Signed in, the plugin hands every member of a tenant the tenant's whole documents folder. That
 * is right for staff, but an employer must never read, replace or delete another organisation's
 * (draft) job PDF, nor upload straight into the folder: employers go through the account
 * endpoints, which run as the system. So an employer (a member who is not staff in that tenant)
 * reads only the files that a job they can read has attached, and writes nothing.
 *
 * Use it as the `accessResultOverride` of the documents collection (inside `denySeekerOnly`).
 * Super admins, staff and keyless requests keep the plugin's own result.
 */

/** More than a site will ever have live at once; a larger site would need a reverse lookup instead. */
const LIMIT = 5000

/** The ids of the files attached to the jobs the request's own read access lets it see. */
const attachedFileIDs = async (req: PayloadRequest, jobsSlug: string): Promise<(number | string)[]> => {
  const jobs = await req.payload.find({
    collection: jobsSlug as CollectionSlug,
    depth: 0,
    disableErrors: true, // a caller who may read no jobs has no files to read either
    limit: LIMIT,
    // The jobs collection's own read rule decides which jobs this caller may see.
    overrideAccess: false,
    pagination: false,
    req,
    select: { jobDescriptionPdf: true } as never,
    where: { jobDescriptionPdf: { exists: true } },
  })

  return (jobs.docs as unknown as { jobDescriptionPdf?: unknown }[]).flatMap((job) => {
    const file = job.jobDescriptionPdf
    const id = typeof file === 'object' && file !== null ? (file as { id?: unknown }).id : file

    return typeof id === 'number' || typeof id === 'string' ? [id] : []
  })
}

export const createPublicJobFilesOverride =
  ({ jobsSlug = DEFAULT_PAYLOAD_JOBS_SLUGS.jobs }: { jobsSlug?: string } = {}) =>
  async ({
    accessKey,
    accessResult,
    req,
  }: {
    accessKey: string
    accessResult: AccessResult
    req: PayloadRequest
  }): Promise<AccessResult> => {
    if (req.user) {
      const user = req.user as MissionControlUser
      if (isSuperAdmin(user) || accessResult === false) return accessResult

      const staffTenants = getUserTenantIDsByRole(user, ['tenant-admin', 'editor'])
      const within = (scope: Where): AccessResult => (accessResult === true ? scope : { and: [accessResult, scope] })

      // Employers never write here: a PDF is uploaded, replaced and removed through the account
      // endpoints. Staff write in their own tenants only.
      if (accessKey !== 'read') return staffTenants.length > 0 ? within({ tenant: { in: staffTenants } }) : false

      // Staff in every tenant the user belongs to keep the plugin's result.
      if (new Set(staffTenants).size >= new Set(getUserTenantIDs(user)).size) return accessResult

      const scopes: Where[] = [{ id: { in: await attachedFileIDs(req, jobsSlug) } }]
      if (staffTenants.length > 0) scopes.push({ tenant: { in: staffTenants } })

      return within({ or: scopes })
    }
    if (!getSiteKeyHeader(req)) return accessResult
    // A site key never writes.
    if (accessKey !== 'read') return false
    if (!(await resolveSiteKey(req))) return false

    const ids = await attachedFileIDs(req, jobsSlug)

    return { id: { in: ids } }
  }
