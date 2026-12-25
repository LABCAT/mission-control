import type { Field, GlobalConfig } from 'payload'

import { authenticatedAccess, superAdminAccess } from './access'
import { tenantPackCreditsField } from './credit-settings'
import {
  DEFAULT_FORM_RETENTION_DAYS,
  FORM_RETENTION_FIELD,
  MAX_FORM_RETENTION_DAYS,
} from './forms'
import { tenantLocationFields } from './location-settings'
import { tenantSessionFields } from './account-sessions'
import { tenantJobFormField } from './job-form-settings'
import { tenantJobListingField } from './job-listing-settings'
import { tenantPublicationField } from './publication-settings'
import { tenantEmailFields } from './email-engine/settings'
import { tenantExpiryField } from './expiry'
import { tenantEmailTransportFields } from './email-engine/transport'
import { tenantEmployerSignupField } from './employer-signup-settings'
import { tenantRetentionField } from './retention'
import { tenantTaxField } from './tax-settings'

// Current ISO 4217 list one from SIX (the maintenance agency), fetched 2026-11-06.
const ISO_4217_CODES = new Set(
  `AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BOV BRL BSD BTN BWP
  BYN BZD CAD CDF CHE CHF CHW CLF CLP CNY COP COU CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB
  EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD
  JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP
  MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR
  RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND
  TOP TRY TTD TWD TZS UAH UGX USD USN UYI UYU UYW UZS VED VES VND VUV WST XAD XAF XAG XAU XBA
  XBB XBC XBD XCD XCG XDR XOF XPD XPF XPT XSU XTS XUA XXX YER ZAR ZMW ZWG`
    .trim()
    .split(/\s+/),
)

type ValidationOptions = {
  siblingData?: Record<string, unknown>
}

const isAggregate = (siblingData?: Record<string, unknown>): boolean =>
  siblingData?.isAggregate === true

const requiredUnlessAggregate = (
  value: unknown,
  options: ValidationOptions,
  message: string,
): string | true =>
  isAggregate(options.siblingData) || (value !== null && value !== undefined && value !== '')
    ? true
    : message

const validateLocales = (value: unknown, options: ValidationOptions): string | true => {
  if (isAggregate(options.siblingData)) return true
  return Array.isArray(value) && value.length > 0 ? true : 'Add at least one locale'
}

export const validateCurrency = (
  value: null | string | undefined,
  options: ValidationOptions = {},
): string | true => {
  if (isAggregate(options.siblingData)) return true
  if (!value) return 'Currency is required'

  return ISO_4217_CODES.has(value)
    ? true
    : 'Use an ISO 4217 currency code, for example VUV'
}

const validateCurrencyMinorUnits = (
  value: null | number | undefined,
  options: ValidationOptions,
): string | true => {
  if (isAggregate(options.siblingData)) return true
  if (value === null || value === undefined) return 'Currency minor units are required'
  if (!Number.isInteger(value) || value < 0 || value > 3) {
    return 'Use a whole number of minor units between 0 and 3'
  }
  return true
}

const validateTimezone = (
  value: null | string | undefined,
  options: ValidationOptions,
): string | true => {
  if (isAggregate(options.siblingData)) return true
  if (!value) return 'Timezone is required'

  try {
    Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return 'Use an IANA timezone, for example Pacific/Efate'
  }
}

const validateDefaultLocale = (
  value: null | string | undefined,
  options: ValidationOptions,
): string | true => {
  if (isAggregate(options.siblingData)) return true
  if (!value) return 'Default locale is required'

  const locales = (options.siblingData?.locales ?? []) as { locale?: null | string }[]
  return locales.some((row) => row?.locale === value)
    ? true
    : 'Default locale must be one of the tenant locales'
}

const showForSiteTenant = (data: Record<string, unknown>): boolean => data?.isAggregate !== true

/**
 * Job-board settings for a tenant. In multi-tenant mode these fields are appended to the
 * host's `tenants` collection; in single-tenant mode they back the `job-board-settings` global.
 * Aggregate tenants (the hub) intentionally leave them empty.
 *
 * `locales` is an array so one tenant can serve several locales later; today Vanuatu Wok uses
 * `['en']` only. Localization of job-board content is a later task, not a limitation here.
 */
export const jobBoardTenantFields: Field[] = [
  {
    name: 'currency',
    type: 'text',
    admin: {
      condition: showForSiteTenant,
      description: 'ISO 4217 code for prices and orders on this tenant.',
    },
    validate: validateCurrency,
  },
  {
    name: 'currencyMinorUnits',
    type: 'number',
    min: 0,
    max: 3,
    admin: {
      condition: showForSiteTenant,
      description: '0 for VUV, 2 for NZD, AUD, USD and most other currencies.',
      step: 1,
    },
    validate: validateCurrencyMinorUnits,
  },
  {
    name: 'timezone',
    type: 'text',
    admin: {
      condition: showForSiteTenant,
      description: 'IANA timezone used for job expiry and scheduled jobs.',
    },
    validate: validateTimezone,
  },
  {
    name: 'locales',
    type: 'array',
    // Avoid the `tenants_locales` table name: Payload mistakes that for its localized-fields
    // table and adds an `_locales` relation that does not exist.
    dbName: 'tenant_locale_list',
    admin: {
      condition: showForSiteTenant,
      description: 'One or more locales for this tenant. Add more when the site is translated.',
    },
    fields: [
      {
        name: 'locale',
        type: 'text',
        required: true,
      },
    ],
    validate: validateLocales,
  },
  {
    name: 'defaultLocale',
    type: 'text',
    admin: {
      condition: showForSiteTenant,
    },
    validate: validateDefaultLocale,
  },
  {
    name: 'taxLabel',
    type: 'text',
    admin: {
      condition: showForSiteTenant,
      description: 'Shown on prices and invoices, for example VAT.',
    },
    validate: (value: null | string | undefined, options: ValidationOptions) =>
      requiredUnlessAggregate(value, options, 'Tax label is required'),
  },
  // Generic location tree: the tenant names its levels and may cap the depth (PJ-99).
  ...tenantLocationFields(showForSiteTenant),
  // Rates, inclusive/exclusive prices, rounding and Xero tax types (PJ-91). Off by default.
  tenantTaxField(showForSiteTenant),
  // When a job goes live and whether it needs review (PJ-32). The rule itself is in
  // `publication.ts`; these are the per-tenant switches it reads.
  tenantPublicationField(showForSiteTenant),
  // What the employer's job form requires and lets them change (S-028).
  tenantJobFormField(showForSiteTenant),
  // Whether volunteer jobs are listed apart from the rest (S-016).
  tenantJobListingField(showForSiteTenant),
  // The employer sign-up: duplicates, invites and disposable addresses (PJ-29).
  tenantEmployerSignupField(showForSiteTenant),
  // How long a site sign-in lasts, with and without "Keep me signed in" (PJ-109).
  ...tenantSessionFields(showForSiteTenant),
  // When a pack's credits become usable: on payment (old site's rule) or on invoice (PJ-120).
  tenantPackCreditsField(showForSiteTenant),
  // What happens to a job after checkout (PJ-32 applies it with `decidePublication`).
  {
    name: 'jobModeration',
    type: 'select',
    defaultValue: 'legacy',
    options: [
      { label: 'Old site rule: publish if approved, paid or on invoice, else review', value: 'legacy' },
      { label: 'Review every job', value: 'review' },
      { label: 'Publish every job straight away', value: 'auto' },
    ],
    admin: {
      condition: showForSiteTenant,
      description: 'Whether new jobs need an admin’s approval before they go live.',
    },
  },
  // How long personal data is kept after a job closes (PJ-88). Default: 12 months, as vwok did.
  tenantRetentionField(showForSiteTenant),
  // Expiry reminders (PJ-52). Default: 5 and 1 days before close, as vwok did.
  tenantExpiryField(showForSiteTenant),
  // Expired jobs (PJ-37, decision 17). Default: the URL keeps resolving with a notice and
  // similar jobs, then answers 410 after `expiredJobGoneAfterMonths`. `gone` matches the legacy
  // site, which hid an expired job the moment it closed.
  {
    name: 'expiredJobMode',
    type: 'select',
    defaultValue: 'notice',
    options: [
      { label: 'Keep the page: notice, noindex, similar jobs, then 410', value: 'notice' },
      { label: 'Gone as soon as it expires (legacy behaviour)', value: 'gone' },
    ],
    admin: {
      condition: showForSiteTenant,
      description: 'What a visitor sees on a job that has closed.',
    },
  },
  {
    name: 'expiredJobGoneAfterMonths',
    type: 'number',
    defaultValue: 12,
    min: 0,
    admin: {
      condition: showForSiteTenant,
      description:
        'Months after an expiry before the page turns into 410 Gone. 0 keeps the notice page for ever.',
    },
  },
  // Public view counter (PJ-37, decision 20 Nov). Generic default off; vwok turns it on.
  {
    name: 'publicJobViews',
    type: 'checkbox',
    defaultValue: false,
    admin: {
      condition: showForSiteTenant,
      description:
        'Show “N views” on a job page. The count comes from the view beacon after the page loads.',
    },
  },
  // AI crawlers in robots.txt (PJ-104, decided 19 Nov). Default allow, which is vwok's legacy
  // behaviour; Bot Fight Mode stays off either way, so a site that turns this off still answers
  // a normal browser and a normal agent.
  {
    name: 'allowAiCrawlers',
    type: 'checkbox',
    defaultValue: true,
    admin: {
      condition: showForSiteTenant,
      description:
        'Let AI crawlers (GPTBot, ClaudeBot, PerplexityBot and the rest) read the public site in robots.txt.',
    },
  },
  // Applying (PJ-25, decided 20 Nov). Generic default: guests may apply. vwok turns it on.
  {
    name: 'accountRequiredToApply',
    type: 'checkbox',
    defaultValue: false,
    admin: {
      condition: showForSiteTenant,
      description: 'When on, only signed-in accounts can apply to a job. Off: guests can apply with an email address.',
    },
  },
  // Organisation pages (PJ-38, decided 19 Nov). vwok keeps the legacy flow: the lister requests a
  // public page and an admin approves it. A tenant that turns this off publishes on the owner's say.
  {
    name: 'organisationPagesNeedApproval',
    type: 'checkbox',
    defaultValue: true,
    admin: {
      condition: showForSiteTenant,
      description:
        'When on, an organisation page only goes public once an admin approves it. Off: the owner switching the page on is enough.',
    },
  },
  {
    name: 'emailFromName',
    type: 'text',
    admin: {
      condition: showForSiteTenant,
    },
    validate: (value: null | string | undefined, options: ValidationOptions) =>
      requiredUnlessAggregate(value, options, 'Email sender name is required'),
  },
  {
    name: 'emailFromAddress',
    type: 'email',
    admin: {
      condition: showForSiteTenant,
    },
    validate: (value: null | string | undefined, options: ValidationOptions) =>
      requiredUnlessAggregate(value, options, 'Email sender address is required'),
  },
  {
    name: 'adminEmail',
    type: 'email',
    admin: {
      condition: showForSiteTenant,
      description: 'Receives contact and moderation notifications.',
    },
    validate: (value: null | string | undefined, options: ValidationOptions) =>
      requiredUnlessAggregate(value, options, 'Admin email is required'),
  },
  // Logo, colours and footer of every email, and how long the email log is kept (PJ-50).
  ...tenantEmailFields(showForSiteTenant),
  // Contact and other public forms (PJ-102). 0 means "email only": the notification is sent
  // and no submission is stored.
  {
    name: FORM_RETENTION_FIELD,
    type: 'number',
    defaultValue: DEFAULT_FORM_RETENTION_DAYS,
    min: 0,
    max: MAX_FORM_RETENTION_DAYS,
    admin: {
      condition: showForSiteTenant,
      description:
        'How many days a form submission is kept before it is deleted. 0 sends the email and stores nothing.',
      step: 1,
    },
    validate: (value: null | number | undefined) => {
      if (value === null || value === undefined) return true
      if (!Number.isInteger(value) || value < 0 || value > MAX_FORM_RETENTION_DAYS) {
        return `Form retention must be a whole number of days between 0 and ${MAX_FORM_RETENTION_DAYS}`
      }
      return true
    },
  },
]

/** Multi-tenant only (PJ-131): how the tenant sends. Not on the single-tenant global, whose sender is never looked up by tenant. */
export const jobBoardMultiTenantFields: Field[] = tenantEmailTransportFields(showForSiteTenant)

export const jobBoardSettingsGlobal = (
  slug = 'job-board-settings',
  extraFields: Field[] = [],
): GlobalConfig => ({
  slug,
  admin: {
    group: 'Settings',
  },
  access: {
    read: authenticatedAccess,
    update: superAdminAccess,
  },
  fields: [...jobBoardTenantFields, ...extraFields],
  versions: false,
})
