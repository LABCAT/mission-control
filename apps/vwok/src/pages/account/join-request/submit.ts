import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleJoinRequest } from '../../../employer-handlers'

// Approve or deny a join request (PJ-82, S-063): POST only.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleJoinRequest(request, env)
