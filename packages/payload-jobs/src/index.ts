import type {
  CollectionConfig,
  CollectionSlug,
  Config,
  GlobalConfig,
  GlobalSlug,
  Plugin,
  TaskSlug,
} from 'payload'

import { accountAuthEndpoints } from './account-auth'
import { withAccountSecurity } from './account-security'
import { accountJobsEndpoints } from './account-jobs'
import { seekerAccountEndpoints } from './seeker-account'
import { withApplicationEndpoints } from './application-endpoints'
import { savedJobsCollection } from './collections/saved-jobs'
import { withSavedJobsCleanup } from './saved-jobs-cleanup'
import { withSavedJobsEndpoints } from './saved-jobs-endpoints'
import { applicationFileDownloadEndpoint, applyEndpoint, type ApplyOptions } from './apply'
import { employerSignupEndpoints, type EmployerSignupOptions } from './employer-signup'
import { withMergeOrganisations } from './merge-organisations'
import { signInEndpoints } from './sign-in'
import {
  formEndpoints,
  purgeFormSubmissionsTask,
  PURGE_FORM_SUBMISSIONS_TASK,
  type FormsOptions,
} from './forms'
import { withViewAs } from './view-as'
import {
  DASHBOARD_COMPONENT_PATH,
  HELP_NAV_LINK_COMPONENT_PATH,
  HELP_VIEW_COMPONENT_PATH,
  HELP_VIEW_PATH,
  type SiteManagerAdminOptions,
} from './admin'
import { raiseJobOrderEndpoint } from './admin-posting'
import { approveJobEndpoint, rejectJobEndpoint, releaseJobsOnSettle } from './approval'
import {
  AUDIT_ACTIONS,
  auditMarkPaid,
  withAuditedDeletes,
  withAuditedRoleChanges,
} from './audit-actions'
import { accountCheckoutEndpoints, jobCheckoutEndpoint, type PurchaseRightsCheck } from './checkout'
import { jobActionEndpoints } from './job-actions'
import type { LocationsOptions } from './collections/locations'
import { locationsCollection, locationsTenantSlugIndex } from './collections/locations'
import { JOB_SEARCH_BLOCK, jobSearchBlock } from './blocks/job-search'
import { LATEST_JOBS_BLOCK, latestJobsBlock } from './blocks/latest-jobs'
import { ORGANISATION_DIRECTORY_BLOCK, organisationDirectoryBlock } from './blocks/organisation-directory'
import { organisationsCollection, withOrganisationField } from './collections/organisations'
import {
  creditLedgerCollection,
  grantPackCreditsOnPaid,
  reversePackCreditsOnCancel,
  organisationHistoryEndpoint,
  refundCreditOnCancel,
  refuseDeleteWhileInCreditLedger,
} from './credits'
import { emailLogCollection } from './email-engine/log'
import { emailSuppressionsCollection } from './email-engine/suppressions'
import { expiringSoonNotifier, jobNotificationHook, orderNotificationHook, organisationNotificationHook, type NotificationHookOptions } from './email-engine/notifications'
import { emailLogRetentionTask } from './email-engine/log-jobs'
import { createEmailEventRegistry, type EmailTemplateEvent } from './email-engine/events'
import type { EmailEngineConfig, RedirectConfig } from './email-engine/send'
import { emailTemplatesCollection } from './email-engine/templates'
import { couponCollection, removeTenantCouponsFor, removeTenantCoupons } from './coupons'
import { withLegacyPasswords } from './legacy-password'
import { tenantLocationSettings, type TenantLocationSource } from './location-settings'
import {
  tenantContentVersionDeleteHook,
  tenantContentVersionHook,
  withContentVersionHooks,
  withGlobalContentVersions,
  type ContentVersionOptions,
} from './content-version'
import { addOnCollection } from './add-ons'
import {
  APPLICATION_FILES_SLUG,
  APPLICATIONS_SLUG,
  applicationFilesCollection,
  applicationsCollection,
  blockDeleteWhileReferencedByApplications,
} from './collections/applications'
import { jobsCollection } from './collections/jobs'
import { menusCollection, removeTenantMenus } from './collections/menus'
import { pagesCollection } from './collections/pages'
import {
  removeTenantSiteSettings,
  seedTenantSiteSettings,
  siteSettingsCollection,
} from './collections/site-settings'
import {
  isOrganisationOwnerByRole,
  orderCollection,
  refuseDeleteWhileOrdered,
  type OrganisationOwnerCheck,
} from './orders'
import { resolvePaymentProviders, type PaymentProviderDefinition } from './payment-providers'
import { expireJobPlacementsTask, PLACEMENTS_FIELD } from './placements'
import { withPersonalDataRemoval } from './anonymise-user'
import { seedTenantLegalPages } from './legal-pages'
import { expireJobsTask } from './expiry'
import { deleteExpiredApplicationsTask, withApplicationDataAction } from './retention'
import { planCollection, withPlanRestrictionGuards } from './plans'
import {
  DEFAULT_PAYLOAD_JOBS_SLUGS,
  resolvePayloadJobsSlugs,
  type PayloadJobsCollectionSlugs,
  type PayloadJobsCollectionsOptions,
} from './slugs'
import { slugRulesFor } from './slug-rules'
import { removeTenantPages, seedTenantSystemPages } from './system-pages'
import {
  auditTenantDelete,
  refuseDeleteWhileTenantHasData,
  tenantCleanup,
} from './tenant-offboarding'
import { taxonomyCollections } from './taxonomies'
import { jobLifecycleHook, orderEventHook } from './plug-points/gate'
import { createPayloadJobsRegistry } from './plug-points/payload-jobs-registry'
import { jobBoardAddOnsField } from './plug-points/tenant-field'
import { jobBoardMultiTenantFields, jobBoardSettingsGlobal, jobBoardTenantFields } from './tenancy'
import { withSiteManagerNav } from './admin/nav'
import { tenantSettingsEndpoint } from './tenant-settings'
import { jobViewEndpoint, type JobViewOptions } from './views'

export * from './access'
export * from './admin'
export * from './account-auth'
export * from './auth-emails'
export * from './seeker-account'
export * from './account-jobs'
export * from './anonymise-user'
export * from './apply'
export * from './audit-log'
export * from './checkout'
export * from './contact-page'
export * from './view-as'
export * from './collections/locations'
export * from './collections/menus'
export * from './collections/organisations'
export * from './blocks/job-search'
export * from './blocks/latest-jobs'
export * from './blocks/organisation-directory'
export * from './collections/pages'
export * from './collections/site-settings'
export * from './coupons'
export * from './credit-settings'
export * from './credits'
export * from './account-security'
export * from './account-verified'
export * from './email'
export * from './email-engine'
export * from './forms'
export * from './kv-atomic'
export * from './legacy-password'
export * from './location-settings'
export * from './money'
export * from './plug-points'
export * from './orders'
export * from './payment-providers'
export * from './slug-rules'
export * from './add-ons'
export * from './collections/jobs'
export * from './collections/applications'
export * from './collections/saved-jobs'
export * from './saved-jobs-endpoints'
export * from './admin-posting'
export * from './approval'
export * from './job-log'
export * from './job-actions'
export * from './job-search-text'
export * from './job-status'
export { addLocalDays, endOfLocalDayAfter, validTimeZone } from './local-time'
export * from './job-form-settings'
export * from './job-listing-settings'
export * from './publication'
export * from './publication-settings'
export * from './account-sessions'
export * from './sign-in'
export * from './employer-signup'
export * from './employer-signup-rules'
export * from './employer-signup-settings'
export * from './merge-organisations'
export * from './legal-pages'
export * from './add-ons-seed'
export * from './catalog'
export * from './placements'
export * from './plans'
export * from './plans-seed'
export * from './pricing'
export * from './rate-limit'
export * from './expiry'
export * from './retention'
export * from './seed/vanuatu'
export * from './seo-fields'
export * from './slugs'
export * from './job-files-access'
export * from './media-access'
export * from './site-keys'
export * from './tenant-settings'
export * from './system-pages'
export * from './tax'
export * from './tax-settings'
export * from './taxonomies'
export * from './views'
export * from './tenancy'
export * from './content-version'
export * from './tenant-offboarding'
export * from './tenant-offboarding-cli'

export type TenancyMode = 'multi' | 'single'

/** Add a delete guard so a document that orders point at is kept (PJ-23). */
const withOrderDeleteGuard = (
  collection: CollectionConfig,
  field: 'jobs' | 'organisation',
  noun: string,
  ordersSlug: string,
): CollectionConfig => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    beforeDelete: [
      refuseDeleteWhileOrdered({ field, noun, ordersSlug }),
      ...(collection.hooks?.beforeDelete ?? []),
    ],
  },
})

/**
 * Every collection this plugin adds that belongs to a tenant, with the resolved slugs.
 * In `multi` mode the host must list each one in the multi-tenant plugin's `collections`,
 * which adds their `tenant` field; Payload otherwise rejects the config.
 */
export const payloadJobsTenantCollections = (
  slugs: PayloadJobsCollectionSlugs = DEFAULT_PAYLOAD_JOBS_SLUGS,
): string[] => [
  slugs.locations,
  slugs.organisations,
  slugs.pages,
  slugs.menus,
  slugs.jobCategories,
  slugs.jobTypes,
  slugs.salaryBands,
  slugs.addOns,
  slugs.plans,
  slugs.jobs,
  slugs.coupons,
  APPLICATION_FILES_SLUG,
  APPLICATIONS_SLUG,
  slugs.orders,
  slugs.creditLedger,
  slugs.siteSettings,
  slugs.emailTemplates,
  slugs.emailLog,
  slugs.emailSuppressions,
  slugs.savedJobs,
]

/**
 * The one place the plugin options become slugs, shared by the plugin and the helpers.
 * `jobsSlug` predates the per-collection options and still wins for the jobs collection.
 */
const resolveSlugsFromOptions = (options: PayloadJobsOptions): PayloadJobsCollectionSlugs => {
  const slugs = resolvePayloadJobsSlugs(options.collections ?? {})
  if (options.jobsSlug !== undefined) slugs.jobs = options.jobsSlug

  return slugs
}

/** `jobsTenantCollections` alias, named for the multi-tenant plugin option it fills. */
export const jobsTenantCollections = (options: PayloadJobsOptions = {}): string[] =>
  payloadJobsTenantCollections(resolveSlugsFromOptions(options))

/** Tenant collections under the default slugs. */
export const PAYLOAD_JOBS_TENANT_COLLECTIONS = payloadJobsTenantCollections() as string[]

export type PayloadJobsFeatures = {
  /** Applications and their private CV files (PJ-25). Defaults to true. */
  applications?: boolean
  /**
   * Organisation job credits: the append-only credit ledger, the History endpoint and the
   * refund of a job cancelled before publishing (PJ-24). Defaults to true.
   */
  credits?: boolean
  /** Coupon codes and their discounts. Defaults to true. */
  coupons?: boolean
  /** Content pages, the system pages seeded per site, and menus (PJ-103). Defaults to true. */
  pages?: boolean
}

/** Orders (PJ-23). Always on: every job board sells listings, even if all are free. */
export type PayloadJobsOrdersOptions = {
  /**
   * Who owns an organisation, so they can answer a member's purchase request. Defaults to
   * `isOrganisationOwnerByRole`: the user's `organisationRole` is `owner` (PJ-62).
   */
  isOrganisationOwner?: OrganisationOwnerCheck
  /**
   * Payment providers beyond core's `invoice`, e.g. `{ key: 'stripe', label: 'Card' }` from a
   * payment add-on. An order may only name a registered provider.
   */
  paymentProviders?: PaymentProviderDefinition[]
  /**
   * What a member may spend for their organisation at checkout (PJ-31). Defaults to
   * `defaultPurchaseRights`: owners and site managers anything; members use credits unless
   * `useCredits` is false and buy only when `canBuy` is true (the per-member switches of PJ-29).
   */
  purchaseRights?: PurchaseRightsCheck
}

export type PayloadJobsEmailOptions = {
  /** Events beyond the built-in ones; one with a built-in's slug replaces it. */
  events?: EmailTemplateEvent[]
  /**
   * The non-production redirect (PJ-94), applied by `sendTemplate` whatever the transport.
   * Return a config to redirect everything; return nothing in production. Read per send.
   * Leave it out when the adapter already redirects (the Cloudflare adapter's `redirect`),
   * or the subject is prefixed twice.
   */
  redirect?: () => Promise<RedirectConfig | undefined> | RedirectConfig | undefined
}

export type PayloadJobsOptions = {
  /**
   * Front-end account auth endpoints for the Astro sites (PJ-81), multi-tenant mode only.
   * The users collection must enable `auth.verify`. Pass `false` to leave them out.
   */
  accountAuth?: EmployerSignupOptions | false
  /**
   * Global cache invalidation (PJ-41). When set, a write to jobs, organisations, pages, menus,
   * taxonomies, locations, plans or the site settings bumps the tenant's content version in the
   * store, and every aggregate site's. The host passes its KV binding getter, e.g.
   * `store: (req) => req.context.env?.CONTENT_CACHE`. Without it no hooks are added.
   */
  contentVersions?: ContentVersionOptions
  /**
   * Super admins can view the site as a site account (PJ-119): adds the `audit-log` collection
   * and the guard rails. Needs multi-tenant mode and account auth. Defaults to on.
   */
  viewAsUser?: boolean
  /**
   * Per-collection overrides: rename any slug and/or override its access. Every internal
   * relationship and query uses the resolved slug, so choosing a slug before your first schema migration needs nothing extra. Renaming one on an installation that already has the tables changes the schema: generate and apply your own app migration for it.
   *
   *   collections: { locations: { slug: 'job-locations' } }
   */
  collections?: PayloadJobsCollectionsOptions
  /**
   * Words that no job category, location or job type slug may be, because they would collide
   * with a route on the site. Defaults to `DEFAULT_RESERVED_SLUGS`.
   */
  reservedSlugs?: readonly string[]
  /** Turn the plugin off without removing it from the config. Defaults to true. */
  enabled?: boolean
  /** Which job-board collections to enable. All default to true. */
  features?: PayloadJobsFeatures
  /**
   * Public form submissions (PJ-102): the site-key endpoint and the retention task. Defaults to
   * on; pass `false` for a host whose forms are only written from the admin.
   */
  forms?: FormsOptions | false
  /**
   * The email engine (PJ-50): per-tenant templates, `sendTemplate` and the email log. On by
   * default; pass `false` to leave it out.
   */
  email?: PayloadJobsEmailOptions | false
  /** Orders: organisation owners and payment providers (PJ-23). */
  orders?: PayloadJobsOrdersOptions
  /** Slug of the host's upload collection for PDF job descriptions. Defaults to `documents`. */
  documentsSlug?: null | string
  /** Slug of the host's upload collection for organisation logos and covers. Defaults to `media`. */
  mediaSlug?: null | string
  /**
   * Job page view counting (PJ-37). The beacon endpoint is always registered; pass the
   * Cloudflare Rate Limiting binding so production limits per visitor, not per isolate.
   */
  jobViews?: JobViewOptions
  /**
   * The apply endpoint (PJ-45): Turnstile secret, rate limiter and the email seam. Only runs
   * when applications are enabled.
   */
  apply?: Pick<ApplyOptions, 'fileLinkTtlSeconds' | 'rateLimiter' | 'sendEmail' | 'turnstile'>
  /** Slug of the auth collection that gets legacy WordPress password support. Defaults to `users`. */
  usersSlug?: string
  /**
   * Slug of the job alerts collection, when that add-on is installed. Personal data removal
   * (PJ-89) deletes the removed person's alert subscriptions. Defaults to `alert-subscriptions`.
   */
  alertSubscriptionsSlug?: string
  /** Slug of the tenant settings global in single-tenant mode. */
  settingsSlug?: string
  /** `multi` requires a tenants collection; `single` uses a job-board settings global. */
  tenancy?: TenancyMode
  /** Slug of the tenants collection in multi-tenant mode. */
  tenantsSlug?: string
  /**
   * Slug of the jobs collection (PJ-19). Kept for compatibility; `collections.jobs.slug`
   * is the newer spelling. When it exists and has the `placements` field
   * (`jobPlacementsField()`), the daily task that expires placements is registered.
   */
  jobsSlug?: string
  /**
   * The tenant-scoped admin for site managers (PJ-30): a cut-down nav and a dashboard of
   * pending jobs and recent orders. Defaults to on. Pass `false` for the stock admin, or an
   * object to keep extra collections in the site manager's menu (e.g. `media`).
   */
  siteManagerAdmin?: boolean | SiteManagerAdminOptions
}

const withApplicationDeleteGuard = (
  collection: CollectionConfig,
  field: 'job' | 'organisation',
  label: string,
): CollectionConfig => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    beforeDelete: [
      ...(collection.hooks?.beforeDelete ?? []),
      blockDeleteWhileReferencedByApplications({ fields: [field], label }),
      // A CV is uploaded before its application exists, so organisations also guard their files.
      ...(field === 'organisation'
        ? [
            blockDeleteWhileReferencedByApplications({
              collection: APPLICATION_FILES_SLUG,
              fields: ['organisation'],
              label,
            }),
          ]
        : []),
    ],
  },
})

/**
 * Keep the credit history: refuse to delete a document credit rows point at (PJ-24), and add
 * any extra endpoints or hooks the collection needs for credits.
 */
const withCreditLedger = (
  collection: CollectionConfig,
  field: 'job' | 'order' | 'organisation',
  noun: string,
  ledgerSlug: string,
  extra: { afterChange?: NonNullable<CollectionConfig['hooks']>['afterChange']; endpoints?: CollectionConfig['endpoints'] } = {},
): CollectionConfig => ({
  ...collection,
  endpoints: [
    ...(Array.isArray(collection.endpoints) ? collection.endpoints : []),
    ...(Array.isArray(extra.endpoints) ? extra.endpoints : []),
  ],
  hooks: {
    ...collection.hooks,
    afterChange: [...(collection.hooks?.afterChange ?? []), ...(extra.afterChange ?? [])],
    beforeDelete: [
      ...(collection.hooks?.beforeDelete ?? []),
      refuseDeleteWhileInCreditLedger({ field, ledgerSlug, noun }),
    ],
  },
})

const resolvedFeatures = (options: PayloadJobsOptions): Required<PayloadJobsFeatures> => ({
  applications: options.features?.applications ?? true,
  credits: options.features?.credits ?? true,
  coupons: options.features?.coupons ?? true,
  pages: options.features?.pages ?? true,
})

/** Job-board collections owned by this plugin. Later tasks append to this list. */
const jobBoardCollections = (
  tenancy: TenancyMode,
  features: Required<PayloadJobsFeatures>,
  mediaSlug: null | string,
  locationsOptions: LocationsOptions,
  slugs: PayloadJobsCollectionSlugs,
  collections: PayloadJobsCollectionsOptions,
  blockSlugs: readonly string[],
  tenantsSlug: string,
): CollectionConfig[] => [
  locationsCollection({
    ...locationsOptions,
    access: collections.locations?.access,
    requireTenant: tenancy === 'multi',
    slug: slugs.locations,
  }),
  withOrderDeleteGuard(
    organisationsCollection({
      access: collections.organisations?.access,
      locationsSlug: slugs.locations,
      mediaSlug,
      slug: slugs.organisations,
      tenantScoped: tenancy === 'multi',
      tenantsSlug,
    }),
    'organisation',
    'organisation',
    slugs.orders,
  ),
  ...(features.pages
    ? [
        pagesCollection({
          access: collections.pages?.access,
          blockSlugs,
          mediaSlug,
          slug: slugs.pages,
          tenantScoped: tenancy === 'multi',
        }),
        menusCollection({
          access: collections.menus?.access,
          pagesSlug: slugs.pages,
          slug: slugs.menus,
          tenantScoped: tenancy === 'multi',
        }),
        siteSettingsCollection({
          access: collections.siteSettings?.access,
          bannerBlockSlugs: blockSlugs.includes('banner') ? ['banner'] : [],
          mediaSlug,
          slug: slugs.siteSettings,
          tenantScoped: tenancy === 'multi',
        }),
      ]
    : []),
]

/**
 * Block slugs the host registered in `config.blocks` (rocketship-payload, PJ-84). The pages
 * layout offers exactly those, so the plugin needs no dependency on the block library and a
 * host with no blocks still gets a page whose layout is an empty list.
 */
const registeredBlockSlugs = (config: Config): string[] =>
  (config.blocks ?? [])
    .map((block) => (typeof block === 'string' ? null : block.slug))
    .filter((slug): slug is string => typeof slug === 'string')

/**
 * Job board plugin for Mission Control. It owns the job-board tenant settings and the
 * job-board collections; later tasks (PJ-16 onwards) add the rest.
 */
const jobBoardPlugin =
  (options: PayloadJobsOptions = {}): Plugin =>
  (incoming: Config): Config => {
    if (options.enabled === false) return incoming

    const tenancy = options.tenancy ?? 'single'
    const tenantsSlug = options.tenantsSlug ?? 'tenants'
    const features = resolvedFeatures(options)
    const collectionOptions = options.collections ?? {}
    const slugs = resolveSlugsFromOptions(options)

    // The registry add-on plugins register their plug points on (PJ-115).
    const registry = createPayloadJobsRegistry({ settingsSlug: options.settingsSlug ?? 'job-board-settings', slugs, tenancy, tenantsSlug })
    const addOnsField = jobBoardAddOnsField(registry)

    let config = incoming

    // mission-control: imported WordPress users keep their passwords (PJ-34), and employers
    // point at their organisation (PJ-18).
    const usersSlug = options.usersSlug ?? 'users'
    config = {
      ...config,
      collections: config.collections?.map((collection) =>
        collection.slug === usersSlug
          ? withAuditedRoleChanges(withSavedJobsCleanup(
              withPersonalDataRemoval(
                withOrganisationField(
                  withLegacyPasswords(collection),
                  tenancy === 'multi',
                  slugs.organisations,
                ),
                {
                  alertSubscriptionsSlug: options.alertSubscriptionsSlug ?? 'alert-subscriptions',
                  applicationsSlug: APPLICATIONS_SLUG,
                  filesSlug: APPLICATION_FILES_SLUG,
                  savedJobsSlug: slugs.savedJobs,
                  usersSlug,
                },
              ),
              { field: 'user', savedJobsSlug: slugs.savedJobs },
            ))
          : collection,
      ),
    }

    const settingsSlug = options.settingsSlug ?? 'job-board-settings'

    // Global cache invalidation (PJ-41). The slugs whose writes change a page: every collection
    // the sites render, except orders, applications, their files and the ledger, which are
    // private and never cached.
    const cacheInvalidation = options.contentVersions
      ? {
          ...options.contentVersions,
          tenantsSlug,
        }
      : undefined
    const cachedContentSlugs: ReadonlySet<string> = new Set([
      slugs.locations,
      slugs.organisations,
      slugs.pages,
      slugs.menus,
      slugs.jobCategories,
      slugs.jobTypes,
      slugs.salaryBands,
      slugs.plans,
      slugs.addOns,
      slugs.jobs,
      slugs.siteSettings,
    ])

    // The location tree may be capped per tenant. Read the limit at write time, so an admin's
    // change to the tenant settings takes effect on the next save.
    const locationsOptions: LocationsOptions = {
      slugRules: slugRulesFor(slugs, options.reservedSlugs),
      limits: async ({ data, req }) => {
        if (tenancy === 'multi') {
          const ref = data.tenant
          const tenantID = ref && typeof ref === 'object' ? ref.id : ref

          if (tenantID === null || tenantID === undefined) return null

          const tenant = await req.payload.findByID({
            collection: tenantsSlug as CollectionSlug,
            depth: 0,
            id: tenantID,
            overrideAccess: true,
            req,
          })

          return tenantLocationSettings(tenant as TenantLocationSource)
        }

        const settings = await req.payload.findGlobal({
          depth: 0,
          overrideAccess: true,
          req,
          slug: settingsSlug as GlobalSlug,
        })

        return tenantLocationSettings(settings as TenantLocationSource)
      },
      requireTenant: tenancy === 'multi',
    }

    // Organisation logos and covers point at the host's upload collection. Without one (a
    // minimal config or a test boot) the images are left out rather than failing the build.
    const hostSlugs = new Set((config.collections ?? []).map((collection) => collection.slug))
    const mediaSlug =
      options.mediaSlug === undefined
        ? hostSlugs.has('media')
          ? 'media'
          : null
        : options.mediaSlug

    // mission-control: the organisation directory block (PJ-38) is the plugin's own, so a host that
    // enables pages gets it in the layout without listing it.
    if (features.pages && !(config.blocks ?? []).some((block) => typeof block !== 'string' && block.slug === ORGANISATION_DIRECTORY_BLOCK)) {
      config = { ...config, blocks: [...(config.blocks ?? []), organisationDirectoryBlock] }
    }

    // mission-control: the latest-jobs block (PJ-39) is the plugin's own too: the theme renders it
    // from the page's data, and without a definition no editor could put it on the home page.
    if (features.pages && !(config.blocks ?? []).some((block) => typeof block !== 'string' && block.slug === LATEST_JOBS_BLOCK)) {
      config = { ...config, blocks: [...(config.blocks ?? []), latestJobsBlock] }
    }

    // mission-control: the home page's job-search block (PJ-84), registered the same way.
    if (features.pages && !(config.blocks ?? []).some((block) => typeof block !== 'string' && block.slug === JOB_SEARCH_BLOCK)) {
      config = { ...config, blocks: [...(config.blocks ?? []), jobSearchBlock] }
    }

    const added = jobBoardCollections(
      tenancy,
      features,
      mediaSlug,
      locationsOptions,
      slugs,
      collectionOptions,
      registeredBlockSlugs(config),
      tenantsSlug,
    )
    const existingSlugs = new Set((config.collections ?? []).map((collection) => collection.slug))
    const clashes = added.filter((collection) => existingSlugs.has(collection.slug))
    if (clashes.length > 0) {
      throw new Error(
        `payload-jobs: these collections already exist: ${clashes.map((c) => c.slug).join(', ')}`,
      )
    }

    config = {
      ...config,
      collections: [
        ...(config.collections ?? []),
        // mission-control: "Merge organisations" for site managers (PJ-29).
        ...added.map((collection) =>
          collection.slug === slugs.organisations
            ? withAuditedDeletes(withMergeOrganisations(collection, { slugs, usersSlug }), AUDIT_ACTIONS.organisationDelete)
            : collection,
        ),
      ],
    }

    // Public form submissions (PJ-102). The host's form-builder collections are detected by
    // slug: without them there is nothing to submit to or purge, so both stay off.
    const formsOptions = options.forms === false ? null : options.forms ?? {}
    const formsSlug = formsOptions?.formsSlug ?? 'forms'
    const formSubmissionsSlug = formsOptions?.submissionsSlug ?? 'form-submissions'

    if (tenancy === 'multi') {
      const tenants = config.collections?.find((collection) => collection.slug === tenantsSlug)

      if (!tenants) {
        throw new Error(
          `payload-jobs: tenancy "multi" requires a "${tenantsSlug}" collection. ` +
            'Create it first or use tenancy: "single".',
        )
      }

      // Public form submissions (PJ-102) do not depend on account auth: a contact form works
      // on a site with no accounts at all.
      const formSubmissionEndpoints =
        formsOptions && hostSlugs.has(formsSlug) && hostSlugs.has(formSubmissionsSlug)
          ? formEndpoints({ ...formsOptions, tenantScoped: true, tenantsSlug })
          : []

      const accountEndpoints = (() => {
        if (options.accountAuth === false) return []

        const accountAuth = { tenantsSlug, ...options.accountAuth }
        const accountUsersSlug = accountAuth.usersSlug ?? 'users'
        const users = config.collections?.find(
          (collection) => collection.slug === accountUsersSlug,
        )
        const verify = typeof users?.auth === 'object' ? users.auth.verify : undefined

        if (!users || !verify) {
          throw new Error(
            `payload-jobs: account auth needs a "${accountUsersSlug}" auth collection with ` +
              'auth.verify enabled. Enable it or pass accountAuth: false.',
          )
        }

        return [
          ...accountAuthEndpoints(accountAuth),
          // The employer's organisation, jobs and history for /account (PJ-82).
          ...accountJobsEndpoints({
            // Where an employer's job PDF is stored (S-034); none, no upload.
            documentsSlug:
              options.documentsSlug === undefined
                ? hostSlugs.has('documents')
                  ? 'documents'
                  : null
                : options.documentsSlug,
            // Where the owner's logo and cover are stored (S-059); none, no upload.
            mediaSlug,
            slugs,
            tenantsSlug,
            usersSlug: accountUsersSlug,
          }),
          // The seeker's own profile and sign-in options for /account (PJ-83).
          ...seekerAccountEndpoints({ rateLimiter: accountAuth.rateLimiter, tenantsSlug, usersSlug: accountUsersSlug }),
          // Email sign-in: magic link + code (PJ-109).
          ...signInEndpoints(accountAuth),
          // Employer sign-up, invites, join requests and member management (PJ-29).
          ...employerSignupEndpoints({ ...accountAuth, slugs }),
          // Checkout for the /account dashboard (PJ-31), on the same site key + token contract.
          ...accountCheckoutEndpoints({
            couponsEnabled: features.coupons,
            creditsEnabled: features.credits,
            isOrganisationOwner: options.orders?.isOrganisationOwner ?? isOrganisationOwnerByRole,
            purchaseRights: options.orders?.purchaseRights,
            rateLimiter: accountAuth.rateLimiter,
            registry,
            settingsSlug,
            slugs,
            tenantScoped: true,
            tenantsSlug,
            usersSlug: accountUsersSlug,
          }),
        ]
      })()

      const securedUsersSlug =
        options.accountAuth === false ? null : (options.accountAuth?.usersSlug ?? 'users')

      config = {
        ...config,
        collections: config.collections?.map((collection) => {
          if (collection.slug === tenantsSlug) {
            return {
              ...collection,
              // Payload routes /api/tenants/* to the collection's endpoints, not the root's.
              endpoints: [
                ...(Array.isArray(collection.endpoints) ? collection.endpoints : []),
                ...accountEndpoints,
                ...formSubmissionEndpoints,
              ],
              fields: [...collection.fields, ...jobBoardTenantFields, ...jobBoardMultiTenantFields, addOnsField],
              hooks: {
                ...collection.hooks,
                // A new site starts with its four system pages (PJ-103).
                afterChange: [
                  ...(collection.hooks?.afterChange ?? []),
                  ...(features.pages
                    ? [
                        seedTenantSystemPages({
                          collectionSlug: slugs.pages,
                          tenantScoped: tenancy === 'multi',
                        }),
                        // And its settings document (PJ-67).
                        seedTenantSiteSettings({
                          collectionSlug: slugs.siteSettings,
                          tenantScoped: tenancy === 'multi',
                        }),
                        // And its privacy policy and terms as drafts (PJ-89).
                        seedTenantLegalPages({
                          blockSlugs: registeredBlockSlugs(config),
                          collectionSlug: slugs.pages,
                          tenantScoped: tenancy === 'multi',
                        }),
                      ]
                    : []),
                  // The site settings live on the tenant row, so saving it bumps the site (PJ-41).
                  ...(cacheInvalidation ? [tenantContentVersionHook(cacheInvalidation)] : []),
                ],
                // Coupons are removed with the tenant: the tenant foreign key would otherwise
                // null them. Add-ons clean up their own data the same way (PJ-115).
                beforeDelete: [
                  ...(collection.hooks?.beforeDelete ?? []),
                  // Orders are kept for accounting: a tenant that has any can't be deleted. This
                  // runs before the plugin removes anything; the delete's transaction rolls back
                  // whatever the host's own hooks did.
                  refuseDeleteWhileOrdered({ field: 'tenant', noun: 'tenant', ordersSlug: slugs.orders }),
                  // Credit history is kept too (PJ-24).
                  ...(features.credits
                    ? [refuseDeleteWhileInCreditLedger({ field: 'tenant', ledgerSlug: slugs.creditLedger, noun: 'tenant' })]
                    : []),
                  // Everything else has to be offboarded first (PJ-93, decision 19): a tenant
                  // goes only once its job-board data is gone. Checked before the cleanups
                  // below run, so a refused delete leaves them untouched.
                  refuseDeleteWhileTenantHasData({ slugs, tenantsSlug }),
                  // A delete that goes through is recorded (S-122), inside its transaction.
                  auditTenantDelete(),
                  // A deleted site takes its pages and menus with it.
                  ...(features.pages
                    ? [
                        tenantCleanup([slugs.pages], removeTenantPages({ collectionSlug: slugs.pages })),
                        tenantCleanup([slugs.menus], removeTenantMenus({ collectionSlug: slugs.menus })),
                        tenantCleanup(
                          [slugs.siteSettings],
                          removeTenantSiteSettings({ collectionSlug: slugs.siteSettings }),
                        ),
                      ]
                    : []),
                  ...(features.coupons
                    ? [
                        tenantCleanup(
                          [slugs.coupons],
                          slugs.coupons === 'coupons'
                            ? removeTenantCoupons
                            : removeTenantCouponsFor(slugs.coupons),
                        ),
                      ]
                    : []),
                ],
                afterDelete: [
                  ...(collection.hooks?.afterDelete ?? []),
                  ...(cacheInvalidation ? [tenantContentVersionDeleteHook(cacheInvalidation)] : []),
                ],
              },
            }
          }

          if (collection.slug === slugs.locations) {
            return {
              ...collection,
              indexes: [...(collection.indexes ?? []), locationsTenantSlugIndex],
            }
          }

          // PJ-149 and PJ-150: the verification link's clock, and a guard on Payload's own auth
          // routes so they cannot be used to get round the site endpoints.
          if (securedUsersSlug && collection.slug === securedUsersSlug) {
            return withAccountSecurity(collection, { tenantsSlug, ...options.accountAuth })
          }

          return collection
        }),
      }
    } else {
      if (config.globals?.some((global) => global.slug === settingsSlug)) {
        throw new Error(`payload-jobs: a "${settingsSlug}" global already exists.`)
      }

      config = {
        ...config,
        globals: [
          ...(config.globals ?? []),
          // In single mode the site settings are one global, so its save bumps the site (PJ-41).
          (cacheInvalidation
            ? withGlobalContentVersions(
                jobBoardSettingsGlobal(settingsSlug, [addOnsField]) as GlobalConfig,
                cacheInvalidation,
              )
            : jobBoardSettingsGlobal(settingsSlug, [addOnsField])) as GlobalConfig,
        ],
      }
    }

    const registeredSlugs = new Set(config.collections?.map((collection) => collection.slug))
    // Job types and categories that a plan is restricted to can't be deleted (PJ-21).
    const taxonomies = withPlanRestrictionGuards(
      taxonomyCollections({
        access: {
          jobCategories: collectionOptions.jobCategories?.access,
          jobTypes: collectionOptions.jobTypes?.access,
          salaryBands: collectionOptions.salaryBands?.access,
        },
        reservedSlugs: options.reservedSlugs,
        slugs,
        tenantScoped: tenancy === 'multi',
      }).filter((collection) => !registeredSlugs.has(collection.slug)),
      {
        jobCategoriesSlug: slugs.jobCategories,
        jobTypesSlug: slugs.jobTypes,
        plansSlug: slugs.plans,
        tenantScoped: tenancy === 'multi',
      },
    )
    const catalogOptions = {
      settingsSlug,
      slugs,
      tenantScoped: tenancy === 'multi',
      tenantsSlug,
    }
    // Plans and add-ons are always on: every job board sells listings, even if all are free.
    const addOns = addOnCollection({
      ...catalogOptions,
      access: collectionOptions.addOns?.access,
    })
    const plans = planCollection({
      ...catalogOptions,
      access: collectionOptions.plans?.access,
    })
    const coupons = features.coupons
      ? [
          couponCollection({
            access: collectionOptions.coupons?.access,
            slug: slugs.coupons,
            tenantScoped: tenancy === 'multi',
          }),
        ]
      : []

    // Expire job placements daily, once there is a jobs collection that has them (PJ-19).
    // Jobs go last: Payload numbers compound index names in collection order, and the
    // existing `tenant_slug_*` indexes of organisations and taxonomies must keep their names.
    const documentsSlug =
      options.documentsSlug === undefined
        ? hostSlugs.has('documents')
          ? 'documents'
          : null
        : options.documentsSlug
    const baseJobs = withSavedJobsCleanup(withOrderDeleteGuard(jobsCollection({
      access: collectionOptions.jobs?.access,
      documentsSlug,
      richTextDescription: Boolean(config.editor),
      slugs,
      tenantScoped: tenancy === 'multi',
      withOrder: true,
    }), 'jobs', 'job', slugs.orders), { field: 'job', savedJobsSlug: slugs.savedJobs })

    // Orders go last, after coupons, so the existing compound index names keep their numbers.
    const paymentProviders = resolvePaymentProviders(options.orders?.paymentProviders ?? [])
    const baseOrders = orderCollection({
      access: collectionOptions.orders?.access,
      couponsEnabled: features.coupons,
      isOrganisationOwner: options.orders?.isOrganisationOwner ?? isOrganisationOwnerByRole,
      paymentProviders,
      slugs,
      tenantScoped: tenancy === 'multi',
      usersSlug,
    })
    // The job, order and organisation emails (PJ-51).
    const notificationOptions: NotificationHookOptions = {
      jobsSlug: slugs.jobs,
      ordersSlug: slugs.orders,
      organisationsSlug: slugs.organisations,
      tenancy,
      usersSlug,
    }
    // Add-ons hear about jobs being published, expired or cancelled (PJ-115).
    const lifecycleJobs: CollectionConfig = {
      ...baseJobs,
      hooks: {
        ...baseJobs.hooks,
        afterChange: [
          ...(baseJobs.hooks?.afterChange ?? []),
          jobLifecycleHook(registry, slugs.jobs),
          ...(options.email === false ? [] : [jobNotificationHook(notificationOptions)]),
        ],
      },
      // The site manager's Approve action (PJ-32): POST /api/<jobs>/:id/approve.
      endpoints: [
        ...(Array.isArray(baseJobs.endpoints) ? baseJobs.endpoints : []),
        approveJobEndpoint({ slugs, tenantScoped: tenancy === 'multi' }),
        rejectJobEndpoint({ slugs, tenantScoped: tenancy === 'multi' }),
        // A site manager's post is billed (S-046): POST /api/<jobs>/:id/invoice raises its order.
        raiseJobOrderEndpoint({
          couponsEnabled: features.coupons,
          creditsEnabled: features.credits,
          isOrganisationOwner: options.orders?.isOrganisationOwner ?? isOrganisationOwnerByRole,
          purchaseRights: options.orders?.purchaseRights,
          registry,
          settingsSlug,
          slugs,
          tenantScoped: tenancy === 'multi',
          tenantsSlug,
        }),
        ...jobActionEndpoints({ slugs, tenantScoped: tenancy === 'multi', tenantsSlug }),
      ],
    }
    // Credits (PJ-24): a job cancelled before publishing gets its credit back, and documents the
    // ledger points at are kept.
    const creditedJobs = features.credits
      ? withCreditLedger(lifecycleJobs, 'job', 'job', slugs.creditLedger, {
          afterChange: [refundCreditOnCancel({ slug: slugs.creditLedger })],
        })
      : lifecycleJobs
    // The view beacon (PJ-37) lives on the jobs collection, so it is the same URL whoever hosts
    // the site: POST /api/<jobs>/:id/view.
    const jobs: CollectionConfig = withAuditedDeletes({
      ...creditedJobs,
      endpoints: [
        ...(Array.isArray(creditedJobs.endpoints) ? creditedJobs.endpoints : []),
        jobViewEndpoint({ rateLimiter: options.jobViews?.rateLimiter, slugs }),
        // The apply form posts here (PJ-45): POST /api/<jobs>/:id/apply.
        ...(features.applications
          ? [applyEndpoint({ ...options.apply, slugs, tenantScoped: tenancy === 'multi', tenantsSlug, usersSlug })]
          : []),
        // Single-tenant checkout for a relisted job (PJ-33): the jobs endpoint relist returns.
        ...(tenancy === 'multi'
          ? []
          : [
              jobCheckoutEndpoint({
                couponsEnabled: features.coupons,
                creditsEnabled: features.credits,
                isOrganisationOwner: options.orders?.isOrganisationOwner ?? isOrganisationOwnerByRole,
                purchaseRights: options.orders?.purchaseRights,
                rateLimiter: options.accountAuth === false ? undefined : options.accountAuth?.rateLimiter,
                registry,
                settingsSlug,
                slugs,
                tenantScoped: false,
                tenantsSlug,
              }),
            ]),
      ],
    }, AUDIT_ACTIONS.jobDelete)
    // Invoice-sync adapters hear about new orders and status changes (PJ-115, PJ-57).
    const eventOrders: CollectionConfig = {
      ...baseOrders,
      hooks: {
        ...baseOrders.hooks,
        afterChange: [
          ...(baseOrders.hooks?.afterChange ?? []),
          orderEventHook(registry),
          ...(options.email === false ? [] : [orderNotificationHook(notificationOptions)]),
          // Release the jobs an order pays for once it is invoiced or paid (PJ-32).
          releaseJobsOnSettle(slugs),
          // A site manager marking an order paid is audited (S-122).
          auditMarkPaid,
        ],
      },
    }
    const orders = features.credits ? withCreditLedger(eventOrders, 'order', 'order', slugs.creditLedger) : eventOrders
    // A paid order grants its pack's credits when the site grants them on payment (PJ-120).
    const grantingOrders: CollectionConfig = features.credits
      ? {
          ...orders,
          hooks: {
            ...orders.hooks,
            afterChange: [
              ...(orders.hooks?.afterChange ?? []),
              grantPackCreditsOnPaid({ slug: slugs.creditLedger, tenantScoped: tenancy === 'multi' }),
              reversePackCreditsOnCancel({ slug: slugs.creditLedger }),
            ],
          },
        }
      : orders
    const creditLedger = features.credits
      ? [creditLedgerCollection({ access: collectionOptions.creditLedger?.access, slugs, tenantScoped: tenancy === 'multi', usersSlug })]
      : []

    // The email engine (PJ-50): templates and the log go last, so no existing compound index
    // name shifts. Both are always tenant-scoped in multi mode.
    const emailEnabled = options.email !== false
    const emailOptions = options.email === false ? {} : (options.email ?? {})
    const emailEvents = createEmailEventRegistry(emailOptions.events)
    const emailCollections = emailEnabled
      ? [
          emailTemplatesCollection({
            access: collectionOptions.emailTemplates?.access,
            events: emailEvents,
            slug: slugs.emailTemplates,
            tenantScoped: tenancy === 'multi',
          }),
          emailLogCollection({
            access: collectionOptions.emailLog?.access,
            slug: slugs.emailLog,
            templatesSlug: slugs.emailTemplates,
            tenantScoped: tenancy === 'multi',
          }),
          emailSuppressionsCollection({
            access: collectionOptions.emailSuppressions?.access,
            slug: slugs.emailSuppressions,
            tenantScoped: tenancy === 'multi',
          }),
        ]
      : []
    const emailEngine: EmailEngineConfig | undefined = emailEnabled
      ? {
          events: emailEvents,
          logSlug: slugs.emailLog,
          suppressionsSlug: slugs.emailSuppressions,
          redirect: emailOptions.redirect,
          settingsSlug,
          templatesSlug: slugs.emailTemplates,
          tenancy,
          tenantsSlug,
        }
      : undefined

    const jobsWithPlacements = [...(config.collections ?? []), jobs].find(
      (collection) => collection.slug === slugs.jobs,
    )
    const hasPlacements = jobsWithPlacements?.fields.some(
      (field) => 'name' in field && field.name === PLACEMENTS_FIELD,
    )
    const jobsConfig = hasPlacements
      ? {
          ...config.jobs,
          tasks: [...(config.jobs?.tasks ?? []), expireJobPlacementsTask({ jobsSlug: slugs.jobs })],
        }
      : config.jobs
    // Delete form submissions past each tenant's retention (PJ-102). The task is registered
    // only when the host actually has the form-builder collections.
    const jobsWithForms =
      formsOptions && hostSlugs.has(formsSlug) && hostSlugs.has(formSubmissionsSlug)
        ? {
            ...jobsConfig,
            tasks: [
              ...(jobsConfig?.tasks ?? []).filter(
                (task) => task.slug !== (PURGE_FORM_SUBMISSIONS_TASK as TaskSlug),
              ),
              purgeFormSubmissionsTask({
                settingsSlug,
                submissionsSlug: formSubmissionsSlug,
                tenantScoped: tenancy === 'multi',
                tenantsSlug,
              }),
            ],
          }
        : jobsConfig

    // Retention (PJ-88): a daily task deletes applications and CV files once the job has been
    // closed for the tenant's retention period.
    const tasksWithRetention: Config['jobs'] = features.applications
      ? {
          ...jobsWithForms,
          tasks: [
            ...(jobsWithForms?.tasks ?? []),
            deleteExpiredApplicationsTask({
              applicationsSlug: APPLICATIONS_SLUG,
              filesSlug: APPLICATION_FILES_SLUG,
              jobsSlug: slugs.jobs,
              settingsSlug,
              tenancy,
              tenantsSlug,
            }),
          ],
        }
      : jobsWithForms

    // Mask and delete email log rows nightly, each tenant by its own periods (PJ-50).
    const tasksWithEmailLog: Config['jobs'] = emailEnabled
      ? {
          ...tasksWithRetention,
          tasks: [
            ...(tasksWithRetention?.tasks ?? []),
            emailLogRetentionTask({ logSlug: slugs.emailLog, settingsSlug, tenancy, tenantsSlug }),
          ],
        }
      : tasksWithRetention

    // Hourly: close jobs past `expiresAt` and send the "closes soon" emails (PJ-52).
    const tasksWithExpiry: Config['jobs'] = {
      ...tasksWithEmailLog,
      tasks: [
        ...(tasksWithEmailLog?.tasks ?? []),
        expireJobsTask({
          emailLogSlug: slugs.emailLog,
          jobsSlug: slugs.jobs,
          notify: emailEnabled ? expiringSoonNotifier(notificationOptions) : undefined,
          settingsSlug,
          tenancy,
          tenantsSlug,
        }),
      ],
    }

    const jobBoardConfig: Config = {
      ...config,
      // The tenant's public settings for its own site (PJ-37). It lives on the API root, not on
      // the tenants collection: a site has no user, and the collection is readable by staff only.
      endpoints: [
        ...(Array.isArray(config.endpoints) ? config.endpoints : []),
        tenantSettingsEndpoint({ jobsSlug: slugs.jobs, tenantsSlug }),
      ],
      // Plans before add-ons: Payload numbers compound index names in collection order, and
      // plans' existing `tenant_key_idx` must keep its name.
      // Applications and their files go after jobs: they relate to it, and the compound
      // index names of the collections before them must not shift.
      collections: withContentVersionHooks(
        [
          ...(config.collections ?? []).map((collection) => {
          if (collection.slug !== slugs.organisations) return collection
          const guarded = features.applications
            ? withApplicationDeleteGuard(collection, 'organisation', 'organisation')
            : collection
          // The History tab's data (PJ-24): orders, credit movements and job events.
          const withHistory = features.credits
            ? withCreditLedger(guarded, 'organisation', 'organisation', slugs.creditLedger, {
                endpoints: [organisationHistoryEndpoint({ slugs, tenantScoped: tenancy === 'multi' })],
              })
            : guarded
          // Page requested / approved emails (PJ-51).
          return options.email === false
            ? withHistory
            : {
                ...withHistory,
                hooks: {
                  ...withHistory.hooks,
                  afterChange: [...(withHistory.hooks?.afterChange ?? []), organisationNotificationHook(notificationOptions)],
                },
              }
        }),
        ...taxonomies,
        plans,
        addOns,
        features.applications ? withApplicationDeleteGuard(jobs, 'job', 'job') : jobs,
        ...coupons,
        ...(features.applications
          ? [
              {
                ...applicationFilesCollection({
                  applicantsSlug: usersSlug,
                  organisationsSlug: slugs.organisations,
                  tenantScoped: tenancy === 'multi',
                }),
                // The signed link in the employer's email (PJ-45).
                endpoints: [applicationFileDownloadEndpoint()],
              },
              withApplicationEndpoints(
                withApplicationDataAction(
                applicationsCollection({
                  applicantsSlug: usersSlug,
                  jobsSlug: slugs.jobs,
                  organisationsSlug: slugs.organisations,
                  tenantScoped: tenancy === 'multi',
                }),
                { applicationsSlug: APPLICATIONS_SLUG, filesSlug: APPLICATION_FILES_SLUG },
              ),
                // Employer list / CSV and the site-manager export (PJ-46).
                { fileLinkTtlSeconds: options.apply?.fileLinkTtlSeconds, slugs, tenantScoped: tenancy === 'multi' },
              ),
            ]
          : []),
        // Seekers' saved jobs (PJ-83). Added before orders so no existing compound index name shifts.
        withSavedJobsEndpoints(
          savedJobsCollection({
            jobsSlug: slugs.jobs,
            slug: slugs.savedJobs,
            usersSlug,
          }),
          { slugs, tenantScoped: tenancy === 'multi' },
        ),
        // Orders go last (PJ-23), so no existing compound index name shifts.
        grantingOrders,
        // The credit ledger after orders (PJ-24), for the same reason.
        ...creditLedger,
        ...emailCollections,
        ],
        cacheInvalidation,
        new Set([
          ...cachedContentSlugs,
          // mission-control: what the host's own collections put on a page: the forms a Form block
          // draws, the documents a job links, and the media a logo or banner shows (PJ-154).
          // Submissions are private and stay out.
          ...(formsOptions && hostSlugs.has(formsSlug) ? [formsSlug] : []),
          ...(documentsSlug && hostSlugs.has(documentsSlug) ? [documentsSlug] : []),
          ...(mediaSlug && hostSlugs.has(mediaSlug) ? [mediaSlug] : []),
        ]),
        // Media has no tenant field, so a write to it bumps every tenant's site.
        new Set(mediaSlug && hostSlugs.has(mediaSlug) ? [mediaSlug] : []),
      ),
      jobs: tasksWithExpiry,
      custom: {
        ...config.custom,
        payloadJobs: {
          enabled: true,
          features,
          registry,
          paymentProviders: paymentProviders.map((provider) => provider.key),
          ...(emailEngine ? { email: emailEngine } : {}),
          // The dashboard and other admin code read the slugs back from here (PJ-80). Every
          // resolved slug travels, so renamed collections (orders, PJ-23) are found.
          // mission-control: the host collections the how-to links to (PJ-113) travel too, so a
          // renamed media, documents or users collection keeps its link; null means "none".
          slugs: {
            ...slugs,
            ...(documentsSlug ? { documentsSlug } : {}),
            ...(mediaSlug ? { mediaSlug } : {}),
            tenants: tenantsSlug,
            usersSlug,
          },
          tenancy,
        },
      },
    }

    if (options.siteManagerAdmin === false) return jobBoardConfig

    // Site managers get a cut-down menu and a dashboard of their own tenant (PJ-30, S-117).
    // Multi-tenant only: single mode has no site managers to scope.
    if (tenancy !== 'multi') return jobBoardConfig

    const siteManagerAdmin = options.siteManagerAdmin === true ? {} : (options.siteManagerAdmin ?? {})

    return {
      // The default menu is built from the resolved slugs, so a renamed collection stays in
      // a site manager's menu (PJ-80). A host allow-list replaces it, as before.
      ...withSiteManagerNav(jobBoardConfig, {
        documentsSlug,
        mediaSlug,
        slugs,
        usersSlug,
        ...siteManagerAdmin,
      }),
      admin: {
        ...jobBoardConfig.admin,
        components: {
          ...jobBoardConfig.admin?.components,
          // The site manager dashboard (PJ-30) and the how-to (PJ-113): the Help page is a
          // custom view at /admin/help, linked from the dashboard and after the nav links.
          // No collections, so no schema change; resolved slugs come from config.custom.
          afterNavLinks: [
            ...(jobBoardConfig.admin?.components?.afterNavLinks ?? []),
            { path: HELP_NAV_LINK_COMPONENT_PATH },
          ],
          beforeDashboard: [
            ...(jobBoardConfig.admin?.components?.beforeDashboard ?? []),
            { path: DASHBOARD_COMPONENT_PATH },
          ],
          views: {
            ...jobBoardConfig.admin?.components?.views,
            // A host's own `help` view wins: only claim the path when it is free.
            ...(jobBoardConfig.admin?.components?.views?.help
              ? {}
              : { help: { Component: HELP_VIEW_COMPONENT_PATH, path: HELP_VIEW_PATH } }),
          },
        },
      },
    }
  }

/**
 * Job board plugin for Mission Control (see `jobBoardPlugin`), plus "view as user" (PJ-119) in
 * multi-tenant mode: the audit log, the view-as auth strategy and the guard rails. Applied last
 * so it sees every collection the job board added. Pass `viewAsUser: false` to leave it out.
 */
export const payloadJobs =
  (options: PayloadJobsOptions = {}): Plugin =>
  (incoming: Config): Config => {
    // Synchronous on purpose: a bad config throws here, not as a rejected promise.
    const config = jobBoardPlugin(options)(incoming) as Config

    if (options.enabled === false || options.viewAsUser === false) return config
    if ((options.tenancy ?? 'single') !== 'multi' || options.accountAuth === false) return config

    return withViewAs(config, {
      accountRoles: options.accountAuth?.accountRoles,
      ordersSlug: resolveSlugsFromOptions(options).orders,
      tenantsSlug: options.tenantsSlug ?? 'tenants',
      usersSlug: options.accountAuth?.usersSlug ?? options.usersSlug ?? 'users',
    })
  }
