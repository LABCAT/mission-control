import { healthResponse } from '@mission-control/launchpad/tenant/health'

import type { SiteEnv } from './env'

/**
 * `/health` for UptimeRobot (PJ-41): the Worker answering is the first check; the second asks the
 * CMS, whose own `/health` checks its database. Never cached.
 */
/** A CMS that does not answer in this long has failed its check, so the monitor gets a 503. */
export const CMS_HEALTH_TIMEOUT_MS = 5000

export const siteHealth = (
  env: SiteEnv,
  fetcher: typeof fetch = fetch,
  timeoutMs: number = CMS_HEALTH_TIMEOUT_MS,
): Promise<Response> =>
  healthResponse({
    cms: async () => {
      const base = env.CMS_URL?.trim()
      // No CMS configured (a local checkout): nothing to check, the Worker alone is the answer.
      if (!base) return
      const response = await fetcher(new URL('/health', base), {
        headers: { 'cache-control': 'no-cache' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) throw new Error(`CMS health ${response.status}`)
    },
    worker: async () => {},
  })
