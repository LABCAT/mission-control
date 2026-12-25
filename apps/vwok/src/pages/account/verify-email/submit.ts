import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleVerifyEmail } from '../../../employer-handlers'

// Seeker email verification (S-075): POST only. Astro answers 405 to anything else.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleVerifyEmail(request, env)
