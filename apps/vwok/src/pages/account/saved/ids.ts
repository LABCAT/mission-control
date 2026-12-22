import type { APIRoute } from 'astro'

import { siteEnv } from '../../../env'
import { handleSavedIds } from '../../../saved-jobs-handlers'

// The saved job ids the save buttons read (PJ-83): GET, never cached.
export const prerender = false

export const GET: APIRoute = async ({ request }) => handleSavedIds(request, await siteEnv())
