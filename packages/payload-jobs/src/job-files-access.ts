import type { AccessResult, CollectionSlug, PayloadRequest } from 'payload'

import { getSiteKeyHeader, resolveSiteKey } from './site-keys'
import { DEFAULT_PAYLOAD_JOBS_SLUGS } from './slugs'

/**
 * Who may read a job's PDF (S-034). Documents are private to the tenant's members, but a job
 * page links its PDF to anyone, so a site key may read exactly the documents that a job it can
 * itself read (published or expired, in the key's tenant) has attached. Everything else in
 * `documents` stays private: a draft's file, a cancelled job's file, an unattached upload, and
 * another tenant's files. The rule is the jobs collection's own read access, not a copy of it.
 *
 * Use it as the `accessResultOverride` of the documents collection (inside `denySeekerOnly`).
 * Signed-in users and keyless requests keep the plugin's own result.
 */

/** More than a site will ever have live at once; a larger site would need a reverse lookup instead. */
const LIMIT = 5000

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
    if (req.user) return accessResult
    if (!getSiteKeyHeader(req)) return accessResult
    // A site key never writes.
    if (accessKey !== 'read') return false
    if (!(await resolveSiteKey(req))) return false

    const jobs = await req.payload.find({
      collection: jobsSlug as CollectionSlug,
      depth: 0,
      limit: LIMIT,
      // The jobs collection's own read rule decides which jobs a site key may see.
      overrideAccess: false,
      pagination: false,
      req,
      select: { jobDescriptionPdf: true } as never,
      where: { jobDescriptionPdf: { exists: true } },
    })
    const ids = (jobs.docs as unknown as { jobDescriptionPdf?: unknown }[]).flatMap((job) => {
      const file = job.jobDescriptionPdf
      const id = typeof file === 'object' && file !== null ? (file as { id?: unknown }).id : file

      return typeof id === 'number' || typeof id === 'string' ? [id] : []
    })

    return { id: { in: ids } }
  }
