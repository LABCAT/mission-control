import type { CollectionBeforeDeleteHook, CollectionConfig } from 'payload'

import { authenticatedAccess, superAdminAccess } from '@mission-control/payload-jobs'

import { sendTestEmailEndpoint } from './tenant-test-email'

// Job-board settings (currency, timezone, locales, email sender) are added to this
// collection by @mission-control/payload-jobs in multi-tenant mode.
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const validateHexColor = (value: null | string | undefined): string | true =>
  value === null || value === undefined || value === '' || HEX_COLOR.test(value)
    ? true
    : 'Use a hex colour, for example #06914b'

const validateSlug = (value: null | string | undefined): string | true =>
  value && SLUG.test(value)
    ? true
    : 'Use lowercase letters, numbers and single hyphens, for example vanuatu-wok'

/**
 * mission-control: a tenant's slug is the scope of its cache keys and content version, and each
 * site app names its own slug (`SITE_SLUG`). Renaming it here would leave the site reading the old
 * scope while every later write bumps the new one, so its pages would never refresh (PJ-154).
 */
export const validateSlugUnchanged = async (
  value: null | string | undefined,
  {
    id,
    operation,
    req,
  }: {
    id?: number | string
    operation?: string
    req?: { payload?: { findByID: (args: Record<string, unknown>) => Promise<unknown> } }
  },
): Promise<string | true> => {
  const valid = validateSlug(value)
  if (valid !== true) return valid
  // Payload hands a field validator the id and the request, not the stored document: read it.
  if (operation !== 'update' || id === undefined || !req?.payload) return true

  const stored = (await req.payload.findByID({
    id,
    collection: 'tenants',
    depth: 0,
    overrideAccess: true,
    req,
  })) as { slug?: null | string } | null

  return stored?.slug && value !== stored.slug
    ? 'The slug cannot change: the site and its cache are keyed by it. Change the site app and this slug together, in a release.'
    : true
}

type TenantMembership = { role?: unknown; tenant?: unknown }

/**
 * Remove user memberships before the tenant row is deleted. The users_tenants.tenant_id
 * column is NOT NULL, so the relationship's ON DELETE SET NULL would otherwise make a
 * tenant delete fail while memberships exist.
 */
export const removeTenantMemberships: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const users = await req.payload.find({
    collection: 'users',
    depth: 0,
    overrideAccess: true,
    pagination: false,
    req,
    where: {
      'tenants.tenant': {
        in: [id],
      },
    },
  })

  await Promise.all(
    users.docs.map((user) => {
      const memberships = (user as { tenants?: null | TenantMembership[] }).tenants ?? []

      return req.payload.update({
        id: user.id,
        collection: 'users',
        data: {
          tenants: memberships.filter((membership) => String(membership.tenant) !== String(id)),
        } as never,
        overrideAccess: true,
        req,
      })
    }),
  )
}

/**
 * Delete a tenant's site keys before the tenant row is deleted. site_keys.tenant_id is
 * NOT NULL, so the relationship's ON DELETE SET NULL would otherwise make a tenant delete
 * fail while keys exist.
 */
export const removeTenantSiteKeys: CollectionBeforeDeleteHook = async ({ id, req }) => {
  await req.payload.delete({
    collection: 'site-keys',
    overrideAccess: true,
    req,
    where: {
      tenant: {
        equals: id,
      },
    },
  })
}

export const Tenants: CollectionConfig = {
  slug: 'tenants',
  admin: {
    defaultColumns: ['name', 'slug', 'isAggregate'],
    group: 'Tenants',
    useAsTitle: 'name',
  },
  access: {
    create: superAdminAccess,
    delete: superAdminAccess,
    read: authenticatedAccess,
    update: superAdminAccess,
  },
  // mission-control: PJ-131 "send a test" for the tenant's email transport.
  endpoints: [sendTestEmailEndpoint],
  hooks: {
    beforeDelete: [removeTenantMemberships, removeTenantSiteKeys],
  },
  fields: [
    {
      name: 'name',
      type: 'text',
      required: true,
    },
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      validate: validateSlugUnchanged as never,
    },
    {
      name: 'domains',
      type: 'array',
      fields: [
        {
          name: 'domain',
          type: 'text',
          required: true,
        },
      ],
    },
    {
      name: 'isAggregate',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: 'Aggregate tenants can read published content from every tenant.',
      },
    },
    {
      name: 'branding',
      type: 'group',
      fields: [
        {
          name: 'logo',
          type: 'upload',
          relationTo: 'media',
        },
        {
          name: 'colorPrimary',
          type: 'text',
          validate: validateHexColor,
        },
        {
          name: 'colorAccent',
          type: 'text',
          validate: validateHexColor,
        },
        {
          name: 'colorHover',
          type: 'text',
          validate: validateHexColor,
        },
      ],
    },
  ],
  versions: false,
}
