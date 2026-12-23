import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleTeamAction } from '../../../team-handlers'

// The owner's team posts (PJ-82, S-060): POST only, same origin, never cached.
export const prerender = false

export const POST: APIRoute = ({ params, request }) => handleTeamAction(request, env, params.action ?? '')
