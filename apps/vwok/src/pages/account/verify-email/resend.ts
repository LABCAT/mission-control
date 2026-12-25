import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleResendVerification } from '../../../employer-handlers'

// A new verification link after the first one expired (PJ-149): POST only.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleResendVerification(request, env)
