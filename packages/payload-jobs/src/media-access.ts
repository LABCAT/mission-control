import type { AccessResult, CollectionBeforeChangeHook, FieldAccess, PayloadRequest, Where } from 'payload'

import {
  getUserOrganisationID,
  getUserTenantIDs,
  getUserTenantIDsByRole,
  hasTenantRole,
  isSuperAdmin,
  type MissionControlUser,
} from './access'

/**
 * Media ownership (PJ-135). The multi-tenant plugin lets every member of a tenant write the
 * tenant's media, so one employer could replace or delete another organisation's logo or cover.
 * Media therefore carries an owning `organisation`:
 *
 * - read stays public (logos and covers are shown on public pages);
 * - update and delete go to super admins, staff (tenant-admin or editor) of the file's tenant,
 *   and the employer whose organisation owns the file;
 * - a file with no owner (every row that predates this) is editable by staff only;
 * - an employer's upload is always owned by their own organisation, and only staff can change
 *   the owner afterwards.
 *
 * Use `createMediaOwnerOverride` as the `accessResultOverride` of the media collection (inside
 * `denySeekerOnly`) and `mediaOwnerFields`/`setMediaOwner` on the collection itself.
 */

export const createMediaOwnerOverride =
  () =>
  ({
    accessKey,
    accessResult,
    req,
  }: {
    accessKey?: string
    accessResult: AccessResult
    req: PayloadRequest
  }): AccessResult => {
    // Create and read keep the plugin's result; only changes to an existing file are narrowed.
    if (accessKey !== 'update' && accessKey !== 'delete') return accessResult
    const user = req.user as MissionControlUser | null | undefined
    if (!user || isSuperAdmin(user) || accessResult === false) return accessResult

    const staffTenants = getUserTenantIDsByRole(user, ['tenant-admin', 'editor'])
    // Staff in every tenant they belong to keep the plugin's result: it is already tenant scoped.
    if (staffTenants.length >= getUserTenantIDs(user).length) return accessResult

    const organisation = getUserOrganisationID(user)
    const scopes: Where[] = []
    if (staffTenants.length > 0) scopes.push({ tenant: { in: staffTenants } })
    // The owner clause counts only in the tenants where the user is an employer: the plugin's
    // result covers every membership, so a stale organisation link must not reach other tenants.
    const employerTenants = getUserTenantIDsByRole(user, ['employer'])
    if (organisation !== null && employerTenants.length > 0) {
      scopes.push({ and: [{ organisation: { equals: organisation } }, { tenant: { in: employerTenants } }] })
    }
    if (scopes.length === 0) return false

    const scope: Where = { or: scopes }

    return accessResult === true ? scope : { and: [accessResult, scope] }
  }

/**
 * Only super admins and staff of the file's own tenant may set or change who owns it. Checked
 * against the file's tenant (`doc` on update, `data` on create), so an employer who is staff on
 * another site decides nothing here.
 */
export const mediaOwnerFieldAccess: FieldAccess = ({ data, doc, req }) => {
  const user = req.user as MissionControlUser | null | undefined
  if (!user) return false
  if (isSuperAdmin(user)) return true
  const tenant = idOf(doc?.tenant) ?? idOf(data?.tenant)

  return tenant !== null && hasTenantRole(user, tenant, ['tenant-admin', 'editor'])
}

const idOf = (value: unknown): null | number | string => {
  if (value === null || value === undefined) return null
  const id = typeof value === 'object' ? (value as { id?: unknown }).id : value

  return typeof id === 'number' || typeof id === 'string' ? id : null
}

/**
 * An employer's upload is owned by their own organisation, whatever the request said, and only
 * when they are an employer in the file's tenant and the organisation belongs to that tenant.
 * Otherwise the file has no owner (staff-only). Super admins and staff of the file's tenant
 * choose the owner themselves.
 */
export const setMediaOwner: CollectionBeforeChangeHook = async ({ data, operation, req }) => {
  if (operation !== 'create') return data
  const user = req.user as MissionControlUser | null | undefined
  if (!user || isSuperAdmin(user)) return data

  const tenant = idOf(data?.tenant)
  if (tenant !== null && hasTenantRole(user, tenant, ['tenant-admin', 'editor'])) return data

  const organisation = getUserOrganisationID(user)
  let owner: null | number | string = null
  if (organisation !== null && tenant !== null && hasTenantRole(user, tenant, ['employer'])) {
    const found = await req.payload
      .findByID({ collection: 'organisations' as never, depth: 0, id: organisation, overrideAccess: true, req })
      .catch(() => null)
    if (found && String(idOf((found as { tenant?: unknown }).tenant)) === String(tenant)) owner = organisation
  }

  return { ...data, organisation: owner }
}
