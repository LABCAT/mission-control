import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

import { getPayload } from 'payload'

import { seedPlans, seedTenantTax } from '@mission-control/payload-jobs'

import config from '../payload.config'
import { vwokPlans } from './vwok-plans'

/**
 * The seed for the PJ-71 journey test (`e2e/`). It fills a THROWAWAY database with what the
 * journey needs: the vwok tenant's tax, add-ons and plans (the real vwok plan seeds, with test
 * tax values, because the real ones are not confirmed yet), a few categories and types, a site
 * key for the Astro site and a staff user who moderates.
 *
 * `E2E_SEED_CONFIRM=1 DATABASE_URL=… pnpm --filter cms seed:e2e <output.json>`
 * Run `seed:tenants` and `seed:locations` first (the e2e runner does). It refuses a database
 * whose URL is not local, so it can never touch Neon.
 */
if (process.env.E2E_SEED_CONFIRM !== '1') {
  throw new Error('Refusing to seed the e2e database. Set E2E_SEED_CONFIRM=1.')
}
const databaseUrl = process.env.DATABASE_URL ?? ''
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(databaseUrl)) {
  throw new Error('Refusing to seed: the e2e seed only runs against a local database.')
}

const outputPath = resolve(process.argv.at(-1) ?? 'e2e-seed.json')
const staffEmail = 'e2e-staff@example.com'
const staffPassword = 'e2e-staff-password-1'

const payload = await getPayload({ config })

try {
  const { docs } = await payload.find({
    collection: 'tenants',
    limit: 1,
    overrideAccess: true,
    where: { slug: { equals: 'vwok' } },
  })
  const tenant = docs[0]
  if (!tenant) throw new Error('Tenant "vwok" not found. Run seed:tenants first.')

  // Test tax: off, so prices are what the plan says. The real values wait for the founder (D1).
  await seedTenantTax({
    payload,
    tax: {
      defaultRateKey: 'vat',
      enabled: false,
      exemptXeroTaxType: null,
      pricesIncludeTax: false,
      rates: [{ key: 'vat', name: 'VAT', rate: 0, xeroTaxType: null }],
      rounding: 'invoice',
    },
    tenantID: tenant.id,
  })
  // The add-on prices are not confirmed either, so only the plans that include none are seeded.
  const plans = vwokPlans.filter((plan) => !plan.includedAddOns?.length)
  await seedPlans({ payload, plans, tenantID: tenant.id })

  const ensure = async (collection: 'job-categories' | 'job-types', name: string, slug: string) => {
    const found = await payload.find({
      collection,
      limit: 1,
      overrideAccess: true,
      where: { and: [{ slug: { equals: slug } }, { tenant: { equals: tenant.id } }] },
    })
    if (found.docs[0]) return found.docs[0]
    return payload.create({ collection, data: { name, slug, tenant: tenant.id } as never, overrideAccess: true })
  }
  await ensure('job-categories', 'Hospitality', 'hospitality')
  await ensure('job-categories', 'Retail', 'retail')
  await ensure('job-types', 'Full time', 'full-time')

  // The first user becomes a super admin, which is what moderation needs.
  const staff = await payload.find({
    collection: 'users',
    limit: 1,
    overrideAccess: true,
    where: { email: { equals: staffEmail } },
  })
  if (!staff.docs[0]) {
    await payload.create({
      collection: 'users',
      data: { _verified: true, email: staffEmail, password: staffPassword, role: 'super-admin' } as never,
      overrideAccess: true,
    })
  }

  const existingKey = await payload.find({
    collection: 'site-keys',
    limit: 1,
    overrideAccess: true,
    where: { label: { equals: 'e2e' } },
  })
  for (const old of existingKey.docs) {
    await payload.delete({ collection: 'site-keys', id: old.id, overrideAccess: true })
  }
  const siteKey = (await payload.create({
    collection: 'site-keys',
    data: { label: 'e2e', tenant: tenant.id } as never,
    overrideAccess: true,
  })) as unknown as { key?: string }
  if (!siteKey.key) throw new Error('The site key was not revealed on creation.')

  mkdirSync(dirname(outputPath), { recursive: true })
  writeFileSync(
    outputPath,
    JSON.stringify({ siteKey: siteKey.key, staffEmail, staffPassword, tenantId: tenant.id }, null, 2),
  )
  payload.logger.info(`e2e seed written to ${outputPath}`)
} finally {
  await payload.destroy()
}
