import type { APIRoute } from 'astro'

import { siteEnv } from '../../../env'
import { handleSave } from '../../../saved-jobs-handlers'

// Save a job (PJ-83): POST only, same-origin, never cached.
export const prerender = false

export const POST: APIRoute = async ({ request }) => handleSave(request, await siteEnv())
