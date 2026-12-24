import type { APIRoute } from 'astro'

import { submitForm } from '../../contact-form'
import { siteEnv } from '../../env'

/**
 * `POST /forms/submit` (PJ-139): where the Form block posts, with or without JavaScript. The
 * CMS does the checks and the email; this forwards the form and sends the visitor back.
 */
export const prerender = false

export const POST: APIRoute = async ({ clientAddress, request }) =>
  submitForm({ clientIp: clientAddress, env: await siteEnv(), request })
