import alerts from './alerts.png'
import analytics from './analytics.png'
import coupons from './coupons.png'
import credits from './credits.png'
import emails from './emails.png'
import jobs from './jobs.png'
import orders from './orders.png'
import organisations from './organisations.png'
import pages from './pages.png'
import privacy from './privacy.png'
import reports from './reports.png'

/**
 * The how-to's screenshots (PJ-113), by the file name a guide names in `screenshot.src`. Imported
 * as assets so the CMS build emits and fingerprints them; only the help view imports this file,
 * so the `payload` CLI never loads a PNG. Captures come from a throwaway demo tenant (README).
 */
export const HELP_SCREENSHOTS: Record<string, string> = {
  'alerts.png': alerts,
  'analytics.png': analytics,
  'coupons.png': coupons,
  'credits.png': credits,
  'emails.png': emails,
  'jobs.png': jobs,
  'orders.png': orders,
  'organisations.png': organisations,
  'pages.png': pages,
  'privacy.png': privacy,
  'reports.png': reports,
}
