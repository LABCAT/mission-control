import type { Config, PayloadComponent } from 'payload'

/**
 * The multi-tenant plugin's redirect for single-document collections (site settings, PJ-67),
 * repaired for a site manager (PJ-136). Two defects in 4.0.0-beta.7, one behind the other:
 *
 * 1. The config hands the component `tenantsArrayFieldName` and `tenantsArrayTenantFieldName`,
 *    and the component reads `tenantArrayFieldName` and `tenantArrayTenantFieldName`. Left
 *    undefined, the user's memberships read as empty, so a user who is not a super admin has no
 *    tenant to open and is sent to `/admin`. Super admins skip the lookup, which is why only
 *    site managers saw it.
 * 2. It decides whether the URL is already right with `docID !== globalTenantDocID`. The URL's
 *    id is a string and a Postgres id is a number, so `"1" !== 1` sends a user who is on their
 *    own document to that same document, again.
 *
 * Only the names and the *type* of the id are fixed here. The plugin still looks the document
 * up with the user's own access, narrowed to a tenant they are a member of, so the redirect
 * cannot lead anywhere the user could not already read.
 */

/** The plugin's own import-map path, which `withGlobalViewRedirectFix` replaces. */
const MULTI_TENANT_REDIRECT_PATH = '@payloadcms/plugin-multi-tenant/rsc#GlobalViewRedirect'

/** The wrapper's import-map path. */
export const GLOBAL_VIEW_REDIRECT_COMPONENT_PATH = '@mission-control/payload-jobs/rsc#GlobalViewRedirect'

/** The prop names the component reads, taken from the ones the plugin's config sets. */
export const redirectPropNames = (args: Record<string, unknown>): Record<string, unknown> => ({
  tenantArrayFieldName: args.tenantArrayFieldName ?? args.tenantsArrayFieldName,
  tenantArrayTenantFieldName: args.tenantArrayTenantFieldName ?? args.tenantsArrayTenantFieldName,
})

/** `"12"` is `12` when the database's ids are numbers; anything else is left as it is. */
export const docIDForDatabase = (
  docID: unknown,
  idType: 'number' | 'text' | string | undefined,
): number | string | undefined => {
  if (typeof docID !== 'string') return docID as number | undefined
  if (idType === 'number' && /^\d+$/.test(docID)) return Number(docID)

  return docID
}

const isRedirectAction = (action: unknown): action is Exclude<PayloadComponent, string> =>
  typeof action === 'object' && action !== null && (action as { path?: string }).path === MULTI_TENANT_REDIRECT_PATH

/**
 * A Payload plugin. Place it after `multiTenantPlugin`: it swaps the plugin's redirect action
 * for the one above and leaves its props, and every other action, as they are.
 */
export const withGlobalViewRedirectFix = (config: Config): Config => ({
  ...config,
  admin: {
    ...config.admin,
    components: {
      ...config.admin?.components,
      actions: config.admin?.components?.actions?.map((action) =>
        isRedirectAction(action) ? { ...action, path: GLOBAL_VIEW_REDIRECT_COMPONENT_PATH } : action,
      ),
    },
  },
})
