import type { APIRoute } from 'astro'
import { env } from 'cloudflare:workers'

import { handleCheckoutSubmit } from '../../../checkout-handlers'

// Pay for a job, or update its price (PJ-82): POST only, same origin, never cached.
export const prerender = false

export const POST: APIRoute = ({ request }) => handleCheckoutSubmit(request, env)
