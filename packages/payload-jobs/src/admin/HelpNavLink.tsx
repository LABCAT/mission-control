import type { ServerProps } from 'payload'

import { canViewHelp, helpPath } from './help'

/**
 * "Help" in the admin nav, after the collection links (PJ-113, S-399).
 *
 * Server component reading the signed-in user: a site manager or super admin gets the link,
 * everyone else gets nothing — the help view refuses them too, so the link never promises a
 * page they cannot open. Uses Payload's own nav-link classes so it sits with the collections
 * above it, and the host's admin route for the href.
 */
export const HelpNavLink = ({ payload, user }: ServerProps) => {
  if (!canViewHelp(user as never)) return null

  const href = helpPath(payload.config.routes.admin ?? 'admin')

  return (
    <div className="nav__link-wrapper">
      <a className="nav__link" href={href} id="nav-help">
        <span className="nav__link-label">Help</span>
      </a>
    </div>
  )
}
