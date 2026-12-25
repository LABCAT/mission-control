import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  CollectionConfig,
  CollectionSlug,
  GlobalConfig,
  PayloadRequest,
} from 'payload'

import {
  ALL_CONTENT_SCOPE,
  bumpContentVersions,
  type ContentVersionStore,
} from '@mission-control/content-cache'

import { afterCommit } from './after-commit'
import { tenantIDOf } from './catalog'
import { JOB_VIEWS_CONTEXT } from './collections/jobs'

/**
 * Global cache invalidation for the sites (PJ-41).
 *
 * The Workers Cache API is per data centre, so a purge issued from the CMS clears only the colo
 * the CMS happens to run in. Instead each site puts its tenant's content version, kept in
 * Cloudflare KV, into its edge cache key; a content write bumps the version, so every colo misses
 * on its next request and renders fresh HTML.
 *
 * A tenant's own site is bumped by its slug, and every aggregate site (the hub) by
 * `ALL_CONTENT_SCOPE`, because a hub lists several tenants' content.
 */

export type ContentVersionWrite = {
  doc: unknown
  operation: 'create' | 'delete' | 'update'
  req: PayloadRequest
}

export type ContentVersionOptions = {
  /**
   * The store the sites read, normally an async getter for the KV binding, so the binding is read
   * inside the request (workerd forbids reading a binding at module scope). `undefined` turns the
   * hooks into no-ops, which is what the Node CLI and the tests without KV get.
   */
  store: () => ContentVersionStore | undefined | Promise<ContentVersionStore | undefined>
  /** Injectable for tests. Defaults to a random id, so two writes never agree. */
  nextVersion?: () => string
  /** Return true to leave a write alone, e.g. a job's view counter. */
  skip?: (write: ContentVersionWrite) => boolean
  /**
   * The scope a single-tenant installation bumps. A site reads its own slug, so a single-tenant
   * host must pass its site slug here; the default `default` is read by no site.
   */
  siteScope?: string
  /** The tenants collection, for turning a document's tenant id into its site slug. */
  tenantsSlug?: string
}

type TenantDoc = { isAggregate?: null | boolean; slug?: null | string }

const siteSlugs = new WeakMap<object, Map<string, string>>()

/** A document's tenant, as an id, or null when it belongs to no site. */
const docTenantID = (doc: unknown): null | number | string =>
  tenantIDOf((doc as { tenant?: unknown } | null | undefined)?.tenant)

/**
 * One publish can touch many documents that share a tenant, so a slug lookup is remembered for
 * the life of the `payload` instance the request uses.
 */
const tenantSlug = async (
  req: PayloadRequest,
  tenantsSlug: string,
  id: number | string,
): Promise<null | string> => {
  const known = siteSlugs.get(req.payload) ?? new Map<string, string>()
  siteSlugs.set(req.payload, known)

  const key = String(id)
  const remembered = known.get(key)
  if (remembered) return remembered

  const tenant = (await req.payload.findByID({
    collection: tenantsSlug as CollectionSlug,
    depth: 0,
    id,
    overrideAccess: true,
    req,
  })) as null | TenantDoc

  if (tenant?.slug) known.set(key, tenant.slug)

  return tenant?.slug ?? null
}

/**
 * Forget a tenant's remembered slug so the next write looks it up again. A renamed or deleted
 * tenant must not keep answering with its old slug: later writes would bump only the old scope.
 * It runs again after the commit, so a lookup made in between cannot re-cache a slug that rolled back.
 */
const forgetTenantSlug = async (req: PayloadRequest, doc: unknown): Promise<void> => {
  const id = (doc as { id?: number | string } | null | undefined)?.id
  if (id === undefined || id === null) return

  const forget = async () => {
    siteSlugs.get(req.payload)?.delete(String(id))
  }
  await forget()
  await afterCommit(req, forget)
}

/** How many times a failed bump is tried, and the pause before each retry. */
const BUMP_ATTEMPTS = 3
const BUMP_RETRY_DELAY_MS = 50

/**
 * Bump each scope to a new version; the store is the only place a version lives. The bump waits for
 * the write's transaction to commit (see `afterCommit`): a version published before its rows are
 * readable would let a page cached in the gap pin old content for the edge TTL.
 */
const bumpScopes = async (
  req: PayloadRequest,
  options: ContentVersionOptions,
  scopes: readonly string[],
): Promise<void> => {
  try {
    await afterCommit(req, async () => {
      try {
        const store = await options.store()
        if (!store) return

        // A scope whose KV write fails keeps its old version, and its pages stay cached for the
        // full edge TTL. So each failed scope is tried again a few times, which bounds the
        // staleness to the retries, not to seven days.
        let remaining = [...new Set(scopes)]
        for (let attempt = 1; attempt <= BUMP_ATTEMPTS && remaining.length > 0; attempt += 1) {
          if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, BUMP_RETRY_DELAY_MS * (attempt - 1)))
          const bumped = await bumpContentVersions(store, remaining, { nextVersion: options.nextVersion })
          remaining = remaining.filter((scope) => !(scope in bumped))
        }
      } catch {
        // The binding getter threw: a missed bump is stale pages until the TTL, never a failed save.
      }
    })
  } catch {
    // Queuing must never fail the content write that triggered it.
  }
}

/**
 * The scopes a document's write affects: its own site, the site it moved from, and every
 * aggregate site. A tenantless document (a hub's own row) bumps only the aggregate scope.
 */
const bumpDoc = async (
  req: PayloadRequest,
  options: ContentVersionOptions,
  doc: unknown,
  previous: unknown,
  everyTenant = false,
): Promise<void> => {
  try {
    await bumpDocScopes(req, options, doc, previous, everyTenant)
  } catch {
    // A tenant lookup that fails must not fail the content write that triggered it.
  }
}

const bumpDocScopes = async (
  req: PayloadRequest,
  options: ContentVersionOptions,
  doc: unknown,
  previous: unknown,
  everyTenant = false,
): Promise<void> => {
  const tenantsSlug = options.tenantsSlug ?? 'tenants'

  if (everyTenant) {
    // A document with no tenant field (an upload) can appear on any site, so every site drops its pages.
    const { docs } = await req.payload.find({
      collection: tenantsSlug as CollectionSlug,
      depth: 0,
      limit: 0,
      overrideAccess: true,
      pagination: false,
      req,
    })
    const slugs = (docs as TenantDoc[]).map((tenant) => tenant.slug).filter((slug): slug is string => Boolean(slug))

    await bumpScopes(req, options, [...slugs, ALL_CONTENT_SCOPE])
    return
  }

  const ids = [...new Set([docTenantID(doc), docTenantID(previous)].filter((id) => id !== null).map(String))]
  const slugs = await Promise.all(ids.map((id) => tenantSlug(req, tenantsSlug, id)))

  await bumpScopes(req, options, [...slugs.filter((slug): slug is string => Boolean(slug)), ALL_CONTENT_SCOPE])
}

/**
 * A tenant row's own scopes: its slug (before and after a rename) plus the aggregate scope, which
 * renders other tenants' settings too. A hub's own row has no tenant site, so only the aggregate.
 */
const tenantScopes = (doc: unknown, previous: unknown): string[] => {
  if ((doc as TenantDoc | null | undefined)?.isAggregate === true) return [ALL_CONTENT_SCOPE]

  const slugs = [doc, previous]
    .map((value) => (value as TenantDoc | null | undefined)?.slug)
    .filter((slug): slug is string => Boolean(slug))

  return [...slugs, ALL_CONTENT_SCOPE]
}

const skipped = (options: ContentVersionOptions, write: ContentVersionWrite): boolean =>
  options.skip?.(write) === true

/**
 * `afterChange` and `afterDelete` hooks for a tenant-scoped content collection. A tenant's own
 * site and every aggregate site drop their cached pages on any write.
 */
export const contentVersionHooks = (
  options: ContentVersionOptions,
  { everyTenant = false }: { everyTenant?: boolean } = {},
): {
  afterChange: CollectionAfterChangeHook[]
  afterDelete: CollectionAfterDeleteHook[]
} => ({
  afterChange: [
    async ({ context, doc, operation, previousDoc, req }) => {
      // The view counter writes through here on every counted view and changes nothing a page shows
      // that is worth a version bump, so it never invalidates the tenant's cached pages.
      if (context?.[JOB_VIEWS_CONTEXT] === true) return doc
      if (!skipped(options, { doc, operation, req })) await bumpDoc(req, options, doc, previousDoc, everyTenant)
      return doc
    },
  ],
  afterDelete: [
    async ({ doc, req }) => {
      await bumpDoc(req, options, doc, null, everyTenant)
      return doc
    },
  ],
})

/** Add the bump hooks to a collection, keeping any hooks it already has. */
export const withContentVersions = (
  collection: CollectionConfig,
  options: ContentVersionOptions,
  hookOptions: { everyTenant?: boolean } = {},
): CollectionConfig => {
  const hooks = contentVersionHooks(options, hookOptions)

  return {
    ...collection,
    hooks: {
      ...collection.hooks,
      afterChange: [...(collection.hooks?.afterChange ?? []), ...hooks.afterChange],
      afterDelete: [...(collection.hooks?.afterDelete ?? []), ...hooks.afterDelete],
    },
  }
}

/**
 * Add the bump hooks to every collection whose slug is in `slugs`, so the hook set is the same
 * for each and a collection outside the list (orders, applications, the ledger) is untouched.
 */
export const withContentVersionHooks = (
  collections: CollectionConfig[],
  options: ContentVersionOptions | undefined,
  slugs: ReadonlySet<string>,
  /** Slugs with no tenant field (uploads): a write to one bumps every tenant's site. */
  everyTenantSlugs: ReadonlySet<string> = new Set(),
): CollectionConfig[] =>
  options === undefined
    ? collections
    : collections.map((collection) =>
        slugs.has(collection.slug)
          ? withContentVersions(collection, options, { everyTenant: everyTenantSlugs.has(collection.slug) })
          : collection,
      )

/**
 * The tenants collection carries the site settings in multi-tenant mode, so a save there bumps
 * the tenant's own slug rather than a `tenant` field.
 */
export const tenantContentVersionHook =
  (options: ContentVersionOptions): CollectionAfterChangeHook =>
  async ({ doc, previousDoc, req }) => {
    await forgetTenantSlug(req, doc)
    await bumpScopes(req, options, tenantScopes(doc, previousDoc))
    return doc
  }

/** The same for a tenant delete. */
export const tenantContentVersionDeleteHook =
  (options: ContentVersionOptions): CollectionAfterDeleteHook =>
  async ({ doc, req }) => {
    await forgetTenantSlug(req, doc)
    await bumpScopes(req, options, tenantScopes(doc, null))
    return doc
  }

/** Add the bump hooks to the tenants collection, keeping any hooks it already has. */
export const withTenantContentVersions = (
  collection: CollectionConfig,
  options: ContentVersionOptions,
): CollectionConfig => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    afterChange: [...(collection.hooks?.afterChange ?? []), tenantContentVersionHook(options)],
    afterDelete: [...(collection.hooks?.afterDelete ?? []), tenantContentVersionDeleteHook(options)],
  },
})

/** The single-tenant settings global: one site, so its scope and the hub's. */
export const withGlobalContentVersions = (
  global: GlobalConfig,
  options: ContentVersionOptions,
): GlobalConfig => ({
  ...global,
  hooks: {
    ...global.hooks,
    afterChange: [
      ...(global.hooks?.afterChange ?? []),
      async ({ doc, req }) => {
        await bumpScopes(req, options, [options.siteScope ?? 'default', ALL_CONTENT_SCOPE])
        return doc
      },
    ],
  },
})
