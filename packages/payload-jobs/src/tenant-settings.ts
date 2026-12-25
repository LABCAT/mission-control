import type { CollectionSlug, Endpoint, PayloadRequest } from 'payload'

import { resolveSiteKey } from './site-keys'

/**
 * The tenant settings a public site renders with (PJ-37). A site has no user, and the `tenants`
 * collection is readable only by signed-in staff, so the site reads this projection instead of
 * the document: currency, locale, timezone, branding and the job-page rules, and nothing else.
 *
 * The list is an allowlist. Anything private (the admin email, the email sender, domains) stays
 * out, so adding a field to the tenant never exposes it by accident.
 */
export const PUBLIC_TENANT_SETTINGS_FIELDS = [
  'accountRequiredToApply',
  'allowAiCrawlers',
  'branding',
  'currency',
  'currencyMinorUnits',
  'defaultLocale',
  'expiredJobGoneAfterMonths',
  'expiredJobMode',
  'jobForm',
  'jobListing',
  'locales',
  'name',
  'publicJobViews',
  'slug',
  'timezone',
] as const

export type PublicTenantSettings = {
  /** Guests are sent to sign in before they can apply (PJ-45). Off by default. */
  accountRequiredToApply?: boolean
  /** The tenant's robots.txt switch for AI crawlers (PJ-104). Default allow. */
  allowAiCrawlers?: boolean
  branding?: { colorAccent?: string; colorHover?: string; colorPrimary?: string; logo?: unknown }
  currency?: string
  currencyMinorUnits?: number
  defaultLocale?: string
  expiredJobGoneAfterMonths?: number
  expiredJobMode?: string
  /** What the job form requires and lets an employer change (S-028). */
  jobForm?: { categoryEditable?: boolean; requireCategory?: boolean }
  /** How the public listing treats jobs (S-016). */
  jobListing?: { typesListedSeparately: boolean }
  /** Resolved slug of the jobs collection (PJ-80), so a site never hard-codes one. */
  jobsSlug?: string
  locales?: { locale?: string }[]
  name: string
  publicJobViews?: boolean
  slug: string
  timezone?: string
}

type TenantDoc = Record<string, unknown> & { id: number | string }

const text = (value: unknown): string | undefined => {
  const trimmed = typeof value === 'string' ? value.trim() : ''

  return trimmed || undefined
}

const number = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/**
 * One tenant document, reduced to the fields a site may read. A missing name or slug means the
 * document is not a tenant, so it is refused rather than half-rendered.
 */
export const publicTenantSettings = (tenant: TenantDoc): PublicTenantSettings | null => {
  const name = text(tenant.name)
  const slug = text(tenant.slug)
  if (!name || !slug) return null

  const branding = tenant.branding as PublicTenantSettings['branding'] | null | undefined
  const locales = Array.isArray(tenant.locales)
    ? (tenant.locales as { locale?: null | string }[])
        .map((row) => ({ locale: text(row?.locale) }))
        .filter((row): row is { locale: string } => Boolean(row.locale))
    : undefined

  return {
    ...(tenant.accountRequiredToApply === true ? { accountRequiredToApply: true } : {}),
    // Explicit `false` only: a tenant that never saved the field reads as the documented default.
    ...(tenant.allowAiCrawlers === false ? { allowAiCrawlers: false } : {}),
    ...(branding && typeof branding === 'object' ? { branding } : {}),
    ...(text(tenant.currency) ? { currency: text(tenant.currency) } : {}),
    ...(number(tenant.currencyMinorUnits) !== undefined
      ? { currencyMinorUnits: number(tenant.currencyMinorUnits) }
      : {}),
    ...(text(tenant.defaultLocale) ? { defaultLocale: text(tenant.defaultLocale) } : {}),
    ...(number(tenant.expiredJobGoneAfterMonths) !== undefined
      ? { expiredJobGoneAfterMonths: number(tenant.expiredJobGoneAfterMonths) }
      : {}),
    ...(text(tenant.expiredJobMode) ? { expiredJobMode: text(tenant.expiredJobMode) } : {}),
    // Only the two switches the form reads, as booleans, never the stored group as it is.
    jobForm: {
      categoryEditable: (tenant.jobForm as { categoryEditable?: unknown } | null | undefined)?.categoryEditable !== false,
      requireCategory: (tenant.jobForm as { requireCategory?: unknown } | null | undefined)?.requireCategory !== false,
    },
    // A boolean for the one rule the site reads, never the stored group as it is.
    jobListing: {
      typesListedSeparately:
        (tenant.jobListing as { typesListedSeparately?: unknown } | null | undefined)?.typesListedSeparately !== false,
    },
    ...(locales && locales.length > 0 ? { locales } : {}),
    name,
    ...(tenant.publicJobViews === true ? { publicJobViews: true } : {}),
    slug,
    ...(text(tenant.timezone) ? { timezone: text(tenant.timezone) } : {}),
  }
}

/** Path on the API root: `GET /api/tenant-settings`. */
export const TENANT_SETTINGS_PATH = '/tenant-settings'

export type SiteSettingsEndpointOptions = {
  /** Resolved jobs slug, so the site can build the beacon URL without guessing it. */
  jobsSlug?: string
  tenantsSlug?: string
}

const respond = (body: unknown, status: number, headers: Record<string, string> = {}): Response =>
  Response.json(body, {
    headers: { 'cache-control': 'public, max-age=60', ...headers },
    status,
  })

/**
 * `GET /api/tenant-settings` — the tenant's public settings for the site whose key made the call.
 *
 * The site key decides the tenant: a key reads its own tenant only, and the aggregate (hub) key
 * reads none, because these settings describe one site. A missing or unknown key is 401, so a
 * probe learns nothing about which sites exist.
 */
export const tenantSettingsEndpoint = ({
  jobsSlug,
  tenantsSlug = 'tenants',
}: SiteSettingsEndpointOptions = {}): Endpoint => ({
  handler: async (req: PayloadRequest) => {
    const siteKey = await resolveSiteKey(req)
    if (!siteKey || siteKey.isAggregate) return respond({ error: 'invalid_site_key' }, 401)

    const result = await req.payload.find({
      collection: tenantsSlug as CollectionSlug,
      depth: 1,
      limit: 1,
      overrideAccess: true,
      pagination: false,
      req,
      where: { id: { equals: siteKey.tenantID } },
    })

    const tenant = result.docs[0] as unknown as TenantDoc | undefined
    if (!tenant) return respond({ error: 'not_found' }, 404)

    const settings = publicTenantSettings(tenant)
    if (!settings) return respond({ error: 'not_found' }, 404)

    return respond(jobsSlug ? { ...settings, jobsSlug } : settings, 200)
  },
  method: 'get',
  path: TENANT_SETTINGS_PATH,
})
