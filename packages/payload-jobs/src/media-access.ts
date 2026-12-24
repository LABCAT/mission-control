import type { AccessResult, CollectionBeforeChangeHook, FieldAccess, PayloadRequest, Where } from 'payload'

import {
  getUserOrganisationID,
  getUserTenantIDs,
  getUserTenantIDsByRole,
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

const isStaff = (user: MissionControlUser) =>
  isSuperAdmin(user) || getUserTenantIDsByRole(user, ['tenant-admin', 'editor']).length > 0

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
    if (organisation !== null) scopes.push({ organisation: { equals: organisation } })
    if (scopes.length === 0) return false

    const scope: Where = { or: scopes }

    return accessResult === true ? scope : { and: [accessResult, scope] }
  }

/** Only staff may set or change who owns a file. */
export const mediaOwnerFieldAccess: FieldAccess = ({ req }) =>
  isStaff(req.user as MissionControlUser)

/** An employer's upload is owned by their own organisation, whatever the request said. */
export const setMediaOwner: CollectionBeforeChangeHook = ({ data, operation, req }) => {
  if (operation !== 'create') return data
  const user = req.user as MissionControlUser | null | undefined
  if (!user || isStaff(user)) return data

  return { ...data, organisation: getUserOrganisationID(user) }
}
