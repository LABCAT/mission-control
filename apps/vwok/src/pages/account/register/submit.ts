import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleRegister } from '../../../employer-handlers'

// Seeker sign-up (S-074): POST only. Astro answers 405 to anything else.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleRegister(request, env)
