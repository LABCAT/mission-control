import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleAcceptInvite } from '../../../employer-handlers'

// Accept an organisation invite (PJ-82, S-060): POST only.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleAcceptInvite(request, env)
