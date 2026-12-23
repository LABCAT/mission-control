import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleJobPdf } from '../../../../job-form-handlers'

// Attach, replace or remove a draft's PDF (S-034): POST only, same origin, never cached.
export const prerender = false

export const POST: APIRoute = ({ params, request }) => handleJobPdf(request, env, params.id ?? '')
