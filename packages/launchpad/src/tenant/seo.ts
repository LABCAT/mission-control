export type SeoMeta = {
  canonical: string
  description?: string
  noindex: boolean
  title: string
}

export type SeoInput = {
  /** Absolute site origin from the tenant, e.g. `https://vanuatuwok.vu`. */
  siteUrl?: null | string
  /** Path of the current page, e.g. `/jobs/123`. Defaults to `/`. */
  path?: null | string
  title: string
  description?: null | string
  /** Search results, filtered listings and error pages stay out of the index. */
  noindex?: boolean
}

/**
 * A canonical URL ends in `/` (except the root) so a page can't be reached under two URLs,
 * and any query string is dropped: filters and search are noindex, so they canonicalise to
 * the unfiltered page.
 */
export const canonicalUrl = (
  siteUrl: null | string | undefined,
  path: null | string | undefined,
): string => {
  const base = (siteUrl ?? '').trim().replace(/\/+$/, '')
  const rawPath = (path ?? '/').split(/[?#]/)[0] ?? '/'
  const normalised = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  const trimmed = normalised.replace(/\/+$/, '')

  return `${base}${trimmed === '' ? '/' : `${trimmed}/`}`
}

/**
 * Pages compose their own title as `Page | <tenant name>`. The site name a manager sets in site
 * settings wins over the tenant's name (PJ-145), so a title that ends in the tenant's name takes
 * the setting's instead. A title that does not end that way (an editor's own SEO title) is kept.
 */
export const withSiteName = (title: string, tenantName: string, siteName: null | string | undefined): string => {
  const site = siteName?.trim()
  const tenant = tenantName.trim()
  if (!site || !tenant || site === tenant) return title
  if (title === tenant) return site

  const suffix = ` | ${tenant}`

  return title.endsWith(suffix) ? `${title.slice(0, -suffix.length)} | ${site}` : title
}

export const seoMeta = (input: SeoInput): SeoMeta => {
  const description = input.description?.trim()

  return {
    canonical: canonicalUrl(input.siteUrl, input.path),
    ...(description ? { description } : {}),
    noindex: input.noindex === true,
    title: input.title.trim(),
  }
}

/** The JSON-LD `JobPosting` shape used on a job page. Optional fields are omitted. */
export type JobPostingStructuredData = {
  '@context': 'https://schema.org'
  '@type': 'JobPosting'
  datePosted?: string
  description?: string
  employmentType?: string
  hiringOrganization: { '@type': 'Organization'; name: string; sameAs?: string }
  baseSalary?: {
    '@type': 'MonetaryAmount'
    currency: string
    value: {
      '@type': 'QuantitativeValue'
      maxValue?: number
      minValue?: number
      unitText: SalaryUnit
      value?: number
    }
  }
  jobLocation?: {
    '@type': 'Place'
    address: { '@type': 'PostalAddress'; addressCountry?: string; addressLocality?: string }
  }
  title: string
  validThrough?: string
}

export type SalaryUnit = 'DAY' | 'HOUR' | 'MONTH' | 'WEEK' | 'YEAR'

const SALARY_UNITS: [RegExp, SalaryUnit][] = [
  [/\b(?:hour(?:ly)?|hr|p\/?h)\b/i, 'HOUR'],
  [/\b(?:day|daily|p\/?d)\b/i, 'DAY'],
  [/\b(?:week(?:ly)?|wk|p\/?w)\b/i, 'WEEK'],
  [/\b(?:month(?:ly)?|mth|p\/?m)\b/i, 'MONTH'],
  [/\b(?:year(?:ly)?|annum|annual(?:ly)?|yr|p\/?a)\b/i, 'YEAR'],
]

const ISO_CURRENCY = /\b(VUV|USD|AUD|NZD|EUR|GBP|FJD|SBD|WST|XPF)\b/i

/**
 * The `baseSalary` a posting can claim from the salary line the employer typed (S-048), or
 * `undefined` when it cannot be read with confidence: no amount, no pay period (Google needs
 * one, and a guess would be wrong), or a line like "Negotiable" or "Voluntary". One amount is a
 * `value`; two or more are the range's `minValue` and `maxValue`. The currency is the line's own
 * ISO code when it has one, otherwise the tenant's.
 */
export const baseSalaryFromText = (
  text: null | string | undefined,
  tenantCurrency?: null | string,
): JobPostingStructuredData['baseSalary'] => {
  const line = text?.trim()
  if (!line) return undefined

  const amounts = [...line.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)]
    .map((match) => Number(match[0].replace(/,/g, '')))
    .filter((amount) => Number.isFinite(amount) && amount > 0)
  const unit = SALARY_UNITS.find(([pattern]) => pattern.test(line))?.[1]
  const currency = (ISO_CURRENCY.exec(line)?.[1] ?? tenantCurrency)?.trim().toUpperCase()
  if (amounts.length === 0 || amounts.length > 2 || !unit || !currency) return undefined

  const [low, high] = [Math.min(...amounts), Math.max(...amounts)]

  return {
    '@type': 'MonetaryAmount',
    currency,
    value: {
      '@type': 'QuantitativeValue',
      unitText: unit,
      ...(low === high ? { value: low } : { maxValue: high, minValue: low }),
    },
  }
}

export const jobPostingStructuredData = (posting: {
  baseSalary?: JobPostingStructuredData['baseSalary']
  countryCode?: null | string
  datePosted?: null | string
  description?: null | string
  employmentType?: null | string
  location?: null | string
  organisationName: string
  organisationUrl?: null | string
  title: string
  validThrough?: null | string
}): JobPostingStructuredData => {
  const data: JobPostingStructuredData = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    hiringOrganization: {
      '@type': 'Organization',
      name: posting.organisationName,
      ...(posting.organisationUrl ? { sameAs: posting.organisationUrl } : {}),
    },
    title: posting.title,
  }

  if (posting.baseSalary) data.baseSalary = posting.baseSalary
  if (posting.datePosted) data.datePosted = posting.datePosted
  if (posting.validThrough) data.validThrough = posting.validThrough
  if (posting.description) data.description = posting.description
  if (posting.employmentType) data.employmentType = posting.employmentType

  if (posting.location) {
    data.jobLocation = {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressLocality: posting.location,
        ...(posting.countryCode ? { addressCountry: posting.countryCode } : {}),
      },
    }
  }

  return data
}
