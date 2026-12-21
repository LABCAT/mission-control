import type { CollectionConfig, Endpoint, PayloadRequest } from 'payload'

import {
  getUserTenantIDsByRole,
  hasAnyTenantRole,
  hasTenantRole,
  isSuperAdmin,
  type MissionControlUser,
} from './access'
import { SAVED_JOBS_SLUG } from './collections/saved-jobs'
import { JOBS_SLUG } from './collections/jobs'

/**
 * Saved Jobs Endpoints (PJ-83).
 * - `GET /api/saved-jobs`           - List saved jobs for the signed-in seeker
 * - `POST /api/saved-jobs`          - Save a job (seeker)
 * - `DELETE /api/saved-jobs/:id`    - Unsaved a job (seeker)
 */

const userOf = (req: PayloadRequest): MissionControlUser | null =>
  (req.user as MissionControlUser | null | undefined) ?? null

/** List saved jobs for the authenticated seeker */
export const listSavedJobsEndpoint: Endpoint = async ({ req }) => {
  const user = userOf(req)
  if (!user) {
    return new Response(JSON.stringify({ error: 'Unauthenticated' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    })
  }

  if (!isSeekerOnly(user)) {
    return new Response(JSON.stringify({ error: 'Forbidden: only seekers can list saved jobs' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Find all saved jobs for this user
  const savedJobs = await req.payload?.find({
    collection: SAVED_JOBS_SLUG,
    where: {
      user: {
        equals: user.id,
      },
    },
    select: {
      job: true,
      tenant: true,
      createdAt: true,
    },
    sort: '-createdAt',
    limit: 100,
  })

  if (!savedJobs || savedJobs.docs.length === 0) {
    return new Response(JSON.stringify({ savedJobs: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Populate job details
  const jobIds = savedJobs.docs.map((doc) => doc.job?.id).filter(Boolean) as string[]
  const jobs = await req.payload?.find({
    collection: JOBS_SLUG,
    where: {
      id: {
        in: jobIds,
      },
    },
    select: {
      title: true,
      slug: true,
      organisation: true,
      status: true,
      closes: true,
      salary: true,
    },
  })

  // Map saved jobs with job details
  const result = savedJobs.docs.map((doc) => {
    const job = jobs?.docs.find((j: any) => j.id === doc.job?.id)
    return {
      id: doc.id,
      job: job || { id: doc.job?.id },
      tenant: doc.tenant,
      createdAt: doc.createdAt,
      isHearted: false, // Will be determined by job detail page context
    }
  })

  return new Response(JSON.stringify({ savedJobs: result }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** Save a job for the authenticated seeker */
export const saveJobEndpoint: Endpoint = async ({ req }) => {
  const user = userOf(req)
  if (!user) {
    return new Response(JSON.stringify({ error: 'Unauthenticated' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    })
  }

  if (!isSeekerOnly(user)) {
    return new Response(JSON.stringify({ error: 'Forbidden: only seekers can save jobs' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Parse the request body to get the job ID
  let { jobId }: { jobId: string } = await req.payload?.req.body.parseBody
    .catch(() => ({ jobId: undefined }))

  if (!jobId) {
    return new Response(JSON.stringify({ error: 'jobId is required' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Check if the job exists
  const job = await req.payload?.findByID({
    collection: JOBS_SLUG,
    id: jobId,
  })

  if (!job) {
    return new Response(JSON.stringify({ error: 'Job not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Check if the user already has this job saved
  const existingSavedJob = await req.payload?.findOne({
    collection: SAVED_JOBS_SLUG,
    where: {
      user: {
        equals: user.id,
      },
      job: {
        equals: jobId,
      },
    },
  })

  if (existingSavedJob) {
    return new Response(JSON.stringify({ error: 'Job already saved' }), {
      status: 409,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Create the saved job document
  const savedJob = await req.payload?.create({
    collection: SAVED_JOBS_SLUG,
    data: {
      user: user.id,
      job: jobId,
      tenant: job.tenant,
    },
    overrideAccess: true, // System code, no user context needed beyond auth check
  })

  return new Response(JSON.stringify({ savedJob }), {
    status: 201,
    headers: { 'content-type': 'application/json' },
  })
}

/** Unsaved a job for the authenticated seeker */
export const unsaveJobEndpoint: Endpoint = async ({ req }) => {
  const user = userOf(req)
  if (!user) {
    return new Response(JSON.stringify({ error: 'Unauthenticated' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    })
  }

  if (!isSeekerOnly(user)) {
    return new Response(JSON.stringify({ error: 'Forbidden: only seekers can unsave jobs' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    })
  }

  const { id } = req.params

  // Find the saved job
  const savedJob = await req.payload?.findByID({
    collection: SAVED_JOBS_SLUG,
    id,
  })

  if (!savedJob) {
    return new Response(JSON.stringify({ error: 'Saved job not found' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Verify the user owns this saved job
  if (savedJob.user?.id !== user.id) {
    return new Response(JSON.stringify({ error: 'Forbidden: not your saved job' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    })
  }

  // Delete the saved job
  await req.payload?.delete({
    collection: SAVED_JOBS_SLUG,
    id,
    overrideAccess: true, // System code
  })

  return new Response(JSON.stringify({ success: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** Check if a job is saved by the authenticated seeker */
export const isJobSavedEndpoint: Endpoint = async ({ req }) => {
  const user = userOf(req)
  if (!user) {
    return new Response(JSON.stringify({ isSaved: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  if (!isSeekerOnly(user)) {
    return new Response(JSON.stringify({ isSaved: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  const { jobId }: { jobId: string } = req.params

  if (!jobId) {
    return new Response(JSON.stringify({ isSaved: false }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  const isSaved = await req.payload?.findByID({
    collection: SAVED_JOBS_SLUG,
    where: {
      user: {
        equals: user.id,
      },
      job: {
        equals: jobId,
      },
    },
    select: ['id'],
  })

  return new Response(JSON.stringify({ isSaved: !!isSaved }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

export { listSavedJobsEndpoint, saveJobEndpoint, unsaveJobEndpoint, isJobSavedEndpoint }