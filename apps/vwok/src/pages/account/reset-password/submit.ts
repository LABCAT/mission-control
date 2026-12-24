import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleResetPassword } from '../../../employer-handlers'

// Password reset (S-078): POST only. Astro answers 405 to anything else.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleResetPassword(request, env)
