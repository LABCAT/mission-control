import type { APIRoute } from 'astro'

import { siteEnv } from '../../../env'
import { handleRemove } from '../../../saved-jobs-handlers'

// Remove a saved job (PJ-83): POST only, same-origin, never cached.
export const prerender = false

export const POST: APIRoute = async ({ request }) => handleRemove(request, await siteEnv())
