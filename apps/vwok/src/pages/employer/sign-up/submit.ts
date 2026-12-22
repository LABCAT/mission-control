import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleEmployerSignup } from '../../../employer-handlers'

// Employer sign-up (PJ-82, S-025): POST only. Astro answers 405 to anything else.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleEmployerSignup(request, env)
