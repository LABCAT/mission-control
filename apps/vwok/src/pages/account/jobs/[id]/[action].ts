import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleJobAction } from '../../../../account-handlers'

// End, cancel or relist a job (PJ-82): POST only, same origin, never cached.
export const prerender = false

export const POST: APIRoute = ({ params, request }) => handleJobAction(request, env, params.id ?? '', params.action ?? '')
