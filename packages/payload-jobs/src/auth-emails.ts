import type { CollectionConfig, PayloadRequest } from 'payload'

import { tenantIDOf } from './catalog'
import { renderEventEmail } from './email-engine/send'

/**
 * Payload sends two emails itself, from the admin panel: the password reset behind "Forgot
 * password?" and the account verification. Both used Payload's default text (PJ-142, S-107), so
 * they ignored the tenant's template and layout. These hooks render them from the same events as
 * the site's own account emails (`account-password-reset`, `account-verify-email`), in the layout
 * of the user's tenant. A user with no tenant, such as the super admin, gets the default text in
 * the default layout. Where the email engine is off they return Payload's own text unchanged.
 *
 * Payload still chooses the sender, so these go out from the CMS's default address; only the
 * text and the layout are the tenant's. (The site's own reset and verify emails go through
 * `sendTemplate` and are sent as the tenant.)
 */

type AuthEmailArgs = { req: PayloadRequest; token: string; user: Record<string, unknown> }

type AuthEmailKind = 'forgotPassword' | 'verify'

const EVENTS: Record<AuthEmailKind, { event: string; linkKey: string; path: (admin: string, resetRoute: string, token: string, slug: string) => string }> = {
  forgotPassword: {
    event: 'account-password-reset',
    linkKey: 'resetLink',
    path: (admin, resetRoute, token) => `${admin}${resetRoute}/${token}`,
  },
  verify: {
    event: 'account-verify-email',
    linkKey: 'verifyLink',
    path: (admin, _resetRoute, token, slug) => `${admin}/${slug}/verify/${token}`,
  },
}

/** The first tenant the user belongs to, which is the site whose layout they see. */
export const userTenantID = (user: Record<string, unknown>): null | number | string => {
  const rows = Array.isArray(user.tenants) ? (user.tenants as { tenant?: unknown }[]) : []

  for (const row of rows) {
    const id = tenantIDOf(row?.tenant)
    if (id !== null) return id
  }

  return null
}

const renderAuthEmail = async (kind: AuthEmailKind, slug: string, { req, token, user }: AuthEmailArgs) => {
  const { config } = req.payload
  const { event, linkKey, path } = EVENTS[kind]
  const origin = (config.serverURL || new URL(req.url ?? 'http://localhost').origin).replace(/\/$/, '')
  const link = `${origin}${path(config.routes.admin, config.admin.routes.reset, token, slug)}`
  const tenantID = userTenantID(user)
  // The tenant's name is the site name; with no tenant the CMS's own sender name stands in.
  const tenantName = tenantID === null ? null : await tenantNameOf(req, tenantID)

  return renderEventEmail(
    req.payload,
    event,
    { [linkKey]: link, siteName: tenantName ?? req.payload.email.defaultFromName },
    { tenant: tenantID },
  )
}

const tenantNameOf = async (req: PayloadRequest, id: number | string): Promise<null | string> => {
  const custom = req.payload.config.custom as { payloadJobs?: { email?: { tenantsSlug?: string } } } | undefined
  const slug = custom?.payloadJobs?.email?.tenantsSlug
  if (!slug) return null

  const tenant = (await req.payload
    .findByID({ collection: slug as never, depth: 0, id, overrideAccess: true })
    .catch(() => null)) as null | { name?: null | string }

  return tenant?.name ?? null
}

/**
 * `auth.forgotPassword` and `auth.verify` options for the users collection:
 *
 *   auth: { ...payloadAuthEmails(Users.slug) }
 */
export const payloadAuthEmails = (
  slug: string,
): { forgotPassword: NonNullable<AuthOptions['forgotPassword']>; verify: NonNullable<Exclude<AuthOptions['verify'], boolean>> } => ({
  forgotPassword: {
    generateEmailHTML: async (args) => (await renderAuthEmail('forgotPassword', slug, args as AuthEmailArgs))?.html ?? defaultHTML(args as AuthEmailArgs, 'forgotPassword', slug),
    generateEmailSubject: async (args) => (await renderAuthEmail('forgotPassword', slug, args as AuthEmailArgs))?.subject ?? 'Reset your password',
  },
  verify: {
    generateEmailHTML: async (args) => (await renderAuthEmail('verify', slug, args as AuthEmailArgs))?.html ?? defaultHTML(args as AuthEmailArgs, 'verify', slug),
    generateEmailSubject: async (args) => (await renderAuthEmail('verify', slug, args as AuthEmailArgs))?.subject ?? 'Verify your email',
  },
})

type AuthOptions = Exclude<CollectionConfig['auth'], boolean | undefined>

/** The engine is off: Payload's own wording, with the link escaped. */
const defaultHTML = ({ req, token }: AuthEmailArgs, kind: AuthEmailKind, slug: string): string => {
  const { config } = req.payload
  const origin = (config.serverURL || new URL(req.url ?? 'http://localhost').origin).replace(/\/$/, '')
  const link = `${origin}${EVENTS[kind].path(config.routes.admin, config.admin.routes.reset, token, slug)}`
  const safe = link.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

  return kind === 'forgotPassword'
    ? `<p>You are receiving this because you (or someone else) asked to reset the password for your account. Open this link to choose a new one:</p><p><a href="${safe}">${safe}</a></p><p>If you did not ask for this, ignore this email and your password stays the same.</p>`
    : `<p>An account was created for this email address. Open this link to verify it:</p><p><a href="${safe}">${safe}</a></p>`
}
