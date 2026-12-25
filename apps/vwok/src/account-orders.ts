import { loadAccountOrder, SAFE_ID, type AccountOrder } from '@mission-control/launchpad/account'
import { clearSignInCookies, signInUrl } from '@mission-control/launchpad/sign-in'
import { readCookie, SESSION_COOKIE } from '@mission-control/launchpad/view-as'

import { siteTenant } from './brand'

export type AccountOrderEnv = { CMS_URL?: string; SITE_KEY?: string }

export type AccountOrderPage =
  | { cookies: string[]; kind: 'redirect'; location: string }
  | { kind: 'not-found' | 'unavailable' }
  | { kind: 'ready'; order: AccountOrder }

export const accountOrderPagePath = (id: string): string => `/account/orders/${encodeURIComponent(id)}`

/**
 * `/account/orders/{id}` (S-069): one order of the signed-in employer's organisation, which the
 * history links to. The CMS decides whose it is: another organisation's order, or one that does
 * not exist, is the same `not-found`, so ids cannot be probed.
 */
export const loadAccountOrderPage = async (request: Request, env: AccountOrderEnv, id: string): Promise<AccountOrderPage> => {
  if (!env.CMS_URL || !env.SITE_KEY || !siteTenant.slug) return { kind: 'unavailable' }
  if (!SAFE_ID.test(id)) return { kind: 'not-found' }

  const here = accountOrderPagePath(id)
  const token = readCookie(request.headers.get('cookie'), SESSION_COOKIE)
  if (!token) return { cookies: [], kind: 'redirect', location: signInUrl(here) }

  const loaded = await loadAccountOrder({ cmsUrl: env.CMS_URL, siteKey: env.SITE_KEY, tenantSlug: siteTenant.slug }, token, id)
  if (loaded.ok) return { kind: 'ready', order: loaded.data }

  if (loaded.code === 'not_authenticated') {
    return {
      cookies: clearSignInCookies({ secure: new URL(request.url).protocol === 'https:' }),
      kind: 'redirect',
      location: signInUrl(here),
    }
  }

  return loaded.code === 'not_found' || loaded.code === 'forbidden' ? { kind: 'not-found' } : { kind: 'unavailable' }
}

