import { isJobAction, JOB_ACTION_NOTICES, runJobAction } from '@mission-control/launchpad/account'
import { ACCOUNT_PATH, clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { isSameOriginPost, readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'
import { checkoutUrl } from './checkout-handlers'
import { SITE_COLLECTIONS } from './site'

/**
 * Posts behind the employer dashboard (PJ-82): end, cancel and relist a job. A relist goes on to
 * the checkout page, where the new draft is paid for. A plain Request to
 * Response function with the environment passed in, so it runs without a Worker and works with
 * JavaScript off. The Astro endpoint in `pages/account/jobs/` is a one-line wrapper.
 *
 * Every answer is a 303 back to a page. The result is a `notice` key, never text, so a link
 * cannot make the page say anything it chose.
 */
export type AccountEnv = { CMS_URL?: string; SITE_KEY?: string }

const NO_STORE = { 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer' }

const redirect = (location: string, cookies: string[] = []): Response => {
  const headers = new Headers({ ...NO_STORE, location })
  for (const cookie of cookies) headers.append('set-cookie', cookie)

  return new Response(null, { headers, status: 303 })
}

const refused = (status: number, message: string): Response =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${message}</title><p>${message}</p>`,
    { headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' }, status },
  )

/** Is this a notice the dashboard knows? The page only ever prints text from its own table. */
export const noticeText = (key: null | string): null | string =>
  key && Object.hasOwn(JOB_ACTION_NOTICES, key) ? JOB_ACTION_NOTICES[key]! : null

export const handleJobAction = async (
  request: Request,
  env: AccountEnv,
  jobId: string,
  action: string,
): Promise<Response> => {
  if (!isSameOriginPost(request)) return refused(403, 'This request is not allowed.')
  if (!isJobAction(action)) return refused(404, 'Not found.')
  if (!env.CMS_URL || !env.SITE_KEY || !siteTenant.slug) return refused(503, 'The account area is not configured.')

  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return redirect(signInUrl(ACCOUNT_PATH))

  const secure = new URL(request.url).protocol === 'https:'
  const result = await runJobAction(
    { cmsUrl: env.CMS_URL, jobsSlug: SITE_COLLECTIONS.jobs, siteKey: env.SITE_KEY },
    token,
    jobId,
    action,
  )

  // A relist made a draft: the employer pays for it on the checkout page, with the plan the
  // expired job had. Without the ids (an older CMS) the dashboard just says the draft exists.
  if (result.ok && action === 'relist' && result.checkoutInput) {
    return redirect(checkoutUrl({ job: String(result.checkoutInput.jobId), plan: String(result.checkoutInput.planId) }))
  }
  if (result.ok) return redirect(`${ACCOUNT_PATH}?notice=${action}`)
  // A session the CMS no longer accepts: clear it and sign in again, coming back to the dashboard.
  if (result.code === 'not_authenticated') return redirect(signInUrl(ACCOUNT_PATH), clearSignInCookies({ secure }))

  return redirect(`${ACCOUNT_PATH}?notice=${result.code}`)
}
