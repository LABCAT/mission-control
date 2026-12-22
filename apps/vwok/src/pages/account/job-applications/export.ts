import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleJobApplicationsExport } from '../../../job-applications-handlers'

// The employer's applications CSV (PJ-82, S-052): GET only, never cached.
export const prerender = false

export const GET: APIRoute = ({ request }) => handleJobApplicationsExport(request, env)
