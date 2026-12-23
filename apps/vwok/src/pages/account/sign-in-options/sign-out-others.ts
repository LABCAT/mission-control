import type { APIRoute } from 'astro'

import { siteEnv } from '../../../env'
import { handleSeekerPost } from '../../../seeker-account-handlers'

// Seeker account form post (PJ-83): POST only, same origin, never cached.
export const prerender = false

export const POST: APIRoute = async ({ request }) => handleSeekerPost(request, await siteEnv(), 'sign-out-others')
