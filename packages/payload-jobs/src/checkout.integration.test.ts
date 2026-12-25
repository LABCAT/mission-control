import { createPayloadRequest, type CollectionConfig, type Field, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { superAdminAccess, type MissionControlUser } from './access'
import { addOnCollection } from './add-ons'
import {
  accountCheckoutEndpoints,
  approvePurchase,
  checkoutJob,
  CheckoutError,
  declinePurchase,
  eligiblePlansForJob,
  previewCheckout,
  type CheckoutInput,
} from './checkout'
import { raiseJobOrderEndpoint } from './admin-posting'
import { ApprovalError, approveJob, approveJobEndpoint, rejectJob, rejectJobEndpoint, releaseJobsOnSettle } from './approval'
import { createEmailEventRegistry } from './email-engine/events'
import { emailLogCollection } from './email-engine/log'
import {
  jobNotificationHook,
  orderNotificationHook,
  type NotificationHookOptions,
} from './email-engine/notifications'
import { tenantEmailFields } from './email-engine/settings'
import { emailTemplatesCollection } from './email-engine/templates'
import { jobsCollection } from './collections/jobs'
import { locationsCollection } from './collections/locations'
import { organisationField, organisationRoleField, organisationsCollection } from './collections/organisations'
import { couponCollection } from './coupons'
import {
  balanceFor,
  creditLedgerCollection,
  grantCredits,
  grantPackCreditsOnPaid,
  organisationHistory,
  refundCreditOnCancel,
  refuseDeleteWhileInCreditLedger,
} from './credits'
import { tenantPackCreditsField } from './credit-settings'
import { endOfLocalDayAfter } from './local-time'
import { orderCollection, refuseDeleteWhileOrdered } from './orders'
import { DEFAULT_PUBLICATION_SETTINGS, tenantPublicationSettings } from './publication'
import { cancelJob, endJobEarly, jobActionEndpoints, relistJob } from './job-actions'
import { JOB_SYSTEM_CONTEXT } from './job-status'
import { tenantPublicationField } from './publication-settings'
import { orderEventHook } from './plug-points/gate'
import type { PaymentProviderRegistration } from './plug-points/definitions'
import { createPayloadJobsRegistry, type PayloadJobsRegistry } from './plug-points/payload-jobs-registry'
import { createRegistry } from './plug-points/registry'
import { planCollection, withPlanRestrictionGuards } from './plans'
import { taxonomyCollections } from './taxonomies'
import { generateSiteKey } from './site-keys'
import { DEFAULT_PAYLOAD_JOBS_SLUGS } from './slugs'
import { bootTestPayload, type TestHarness } from './test'

type User = MissionControlUser & { collection: 'users'; email: string; id: number; role: 'user' }
type Doc = Record<string, any> & { id: number }

const withHooks = (collection: CollectionConfig, hooks: { afterChange?: any[]; beforeDelete?: any[] }): CollectionConfig => ({
  ...collection,
  hooks: {
    ...collection.hooks,
    afterChange: [...(collection.hooks?.afterChange ?? []), ...(hooks.afterChange ?? [])],
    beforeDelete: [...(hooks.beforeDelete ?? []), ...(collection.hooks?.beforeDelete ?? [])],
  },
})

/**
 * Order events as #96 (PJ-57) emits them, heard by a spy invoice-sync adapter shaped like the
 * Xero one: `queue` writes an outbox row with the order's request (like `queueXeroInvoiceSync`),
 * and each handler records the order's status as committed when it is called (it reads without
 * the request, so it sees only what other connections would see: what an outside call would).
 */
const ctx = { settingsSlug: 'job-board-settings', slugs: DEFAULT_PAYLOAD_JOBS_SLUGS, tenancy: 'multi' as const, tenantsSlug: 'tenants' }
const registry = createPayloadJobsRegistry(ctx)
const orderEvents: { committed: null | string; from?: string; kind: 'created' | 'statusChanged'; orderID: number | string; status: string }[] = []
const committedStatus = async (payload: Payload, orderID: number | string): Promise<null | string> =>
  ((await payload.findByID({ collection: 'orders', depth: 0, disableErrors: true, id: orderID, overrideAccess: true })) as null | Doc)?.status ?? null
registry.invoiceSync.register({
  key: 'spy',
  label: 'Spy',
  onOrderCreated: async ({ orderID, payload, status }) => {
    orderEvents.push({ committed: await committedStatus(payload, orderID), kind: 'created', orderID, status })
  },
  onOrderStatusChanged: async ({ from, orderID, payload, status }) => {
    orderEvents.push({ committed: await committedStatus(payload, orderID), from, kind: 'statusChanged', orderID, status })
  },
  queue: async ({ orderID, payload, req }) => {
    await payload.create({ collection: 'outbox' as never, data: { orderID: String(orderID) } as never, overrideAccess: true, req })
  },
})
const options = { registry }

/** The same, but the invoice provider refuses every payment: checkout fails after its order write. */
const failingRegistry = (): PayloadJobsRegistry => {
  const providers = createRegistry<PaymentProviderRegistration>('payment provider')
  providers.register({ createPayment: () => ({ status: 'failed' }), currencies: '*', key: 'invoice', label: 'Invoice' })
  providers.register({ createPayment: () => ({ status: 'paid' }), currencies: '*', key: 'free', label: 'Free' })
  providers.register({ createPayment: () => ({ status: 'paid' }), currencies: '*', key: 'credit', label: 'Job credit' })
  return { ...createPayloadJobsRegistry(ctx), invoiceSync: registry.invoiceSync, paymentProviders: providers }
}

const Outbox: CollectionConfig = { slug: 'outbox', fields: [{ name: 'orderID', type: 'text', required: true }], versions: false }

/** The ledger and orders first: the harness deletes in this order, and the guards keep referenced rows. */
const emailHooks: NotificationHookOptions = {
  jobsSlug: 'jobs',
  ordersSlug: 'orders',
  organisationsSlug: 'organisations',
  tenancy: 'multi',
  usersSlug: 'users',
}
const emailEvents = createEmailEventRegistry()

const collections = (): CollectionConfig[] => [
  creditLedgerCollection(),
  withHooks(orderCollection(), {
    afterChange: [orderEventHook(registry), orderNotificationHook(emailHooks), releaseJobsOnSettle(), grantPackCreditsOnPaid()],
  }),
  withHooks(jobsCollection({ richTextDescription: false, withOrder: true }), {
    afterChange: [refundCreditOnCancel(), jobNotificationHook(emailHooks)],
    beforeDelete: [refuseDeleteWhileInCreditLedger({ field: 'job', noun: 'job' }), refuseDeleteWhileOrdered({ field: 'jobs', noun: 'job' })],
  }),
  couponCollection(),
  organisationsCollection({ mediaSlug: null }),
  planCollection(),
  addOnCollection(),
  locationsCollection({ requireTenant: true }),
  ...withPlanRestrictionGuards(taxonomyCollections({ tenantScoped: true })),
  emailTemplatesCollection({ events: emailEvents }),
  emailLogCollection(),
]

const SiteKeys: CollectionConfig = {
  slug: 'site-keys',
  access: { create: superAdminAccess, read: superAdminAccess },
  fields: [
    { name: 'label', type: 'text', required: true },
    { name: 'tenant', type: 'relationship', relationTo: 'tenants', required: true },
    { name: 'keyHash', type: 'text', required: true, unique: true },
  ],
  versions: false,
}

const tenantFields: Field[] = [
  { name: 'adminEmail', type: 'email' },
  { name: 'emailFromAddress', type: 'email' },
  { name: 'emailFromName', type: 'text' },
  ...tenantEmailFields(),
  { name: 'currency', type: 'text' },
  { name: 'timezone', type: 'text' },
  tenantPublicationField(),
  tenantPackCreditsField(),
]

/** PJ-29's per-member switches, as the default purchase rights read them. */
const userFields: Field[] = [
  organisationField(),
  organisationRoleField(),
  { name: 'canBuy', type: 'checkbox' },
  { name: 'useCredits', type: 'checkbox' },
]

const DAY = 24 * 60 * 60 * 1000

describe('checkout integration', () => {
  let harness: TestHarness
  let payload: TestHarness['payload']
  const system = { overrideAccess: true } as const
  const users: Record<string, User> = {}
  const orgs: Record<string, Doc> = {}
  const plans: Record<string, Doc> = {}
  let enhanced: Doc
  let category: Doc
  let otherCategory: Doc
  let categoryB: Doc
  let siteKeyA = ''
  const mailed: { subject: string; to: string }[] = []

  const makeUser = async (label: string, tenants: User['tenants'], extra: Record<string, unknown> = {}): Promise<User> => {
    const doc = (await payload.create({
      collection: 'users',
      data: {
        email: `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.invalid`,
        password: 'test-password',
        role: 'user',
        tenants,
        ...extra,
      },
      ...system,
    })) as Doc
    return { collection: 'users', email: doc.email, id: doc.id, role: 'user', tenants, ...extra } as User
  }

  const org = async (tenant: number, name: string): Promise<Doc> =>
    (await payload.create({
      collection: 'organisations',
      data: { name, slug: `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`, tenant },
      ...system,
    })) as Doc

  const job = async (organisation: Doc, extra: Record<string, unknown> = {}): Promise<Doc> =>
    (await payload.create({
      collection: 'jobs',
      data: {
        categories: [category.id],
        organisation: organisation.id,
        status: 'draft',
        tenant: organisation.tenant,
        title: `Job ${Math.random().toString(36).slice(2, 10)}`,
        ...extra,
      },
      ...system,
    })) as Doc

  const reqFor = (user: null | User) => createPayloadRequest({ payload, user: user as never })

  const checkout = async (user: null | User, input: Partial<CheckoutInput> & { jobId: number }, tenantID = harness.tenantA.id) =>
    checkoutJob({
      options,
      input: { addOnIds: [], closeDate: null, couponCode: null, planId: plans.regular.id, useCredit: false, ...input },
      payload,
      req: await reqFor(user),
      tenantID,
      user,
    })

  const read = async (collection: string, id: number): Promise<Doc> =>
    (await payload.findByID({ collection: collection as never, depth: 0, id, ...system })) as Doc

  const ordersOf = async (jobID: number): Promise<Doc[]> =>
    (await payload.find({ collection: 'orders', depth: 0, pagination: false, where: { jobs: { in: [jobID] } }, ...system })).docs as Doc[]

  const ledger = async (organisation: Doc): Promise<Doc[]> =>
    (
      await payload.find({
        collection: 'credit-ledger',
        depth: 0,
        pagination: false,
        sort: 'createdAt',
        where: { organisation: { equals: organisation.id } },
        ...system,
      })
    ).docs as Doc[]

  const refused = (code: string) => (error: unknown) => error instanceof CheckoutError && error.code === code

  /** A credit the organisation already holds, from a paid pack order. */
  const giveCredits = async (organisation: Doc, credits: number): Promise<void> => {
    const order = (await payload.create({
      collection: 'orders',
      data: {
        currency: 'VUV',
        discount: 0,
        organisation: organisation.id,
        paymentMethod: 'invoice',
        paymentProvider: 'invoice',
        status: 'paid',
        subtotal: 1,
        tax: 0,
        tenant: organisation.tenant,
        total: 1,
      },
      ...system,
    })) as Doc
    await grantCredits({ credits, order: order.id, payload })
  }

  beforeAll(async () => {
    harness = await bootTestPayload({
      collections: collections(),
      globalCollections: [SiteKeys, Outbox],
      tenantData: (which) =>
        which === 'A'
          ? { adminEmail: 'admin-a@site.test', currency: 'VUV', emailFromAddress: 'hello-a@site.test', emailFromName: 'Site A', timezone: 'Pacific/Efate' }
          // Tenant B grants a pack's credits on invoice instead of on payment (PJ-120).
          : { currency: 'NZD', packCreditsUsableAt: 'on_invoice', timezone: 'Pacific/Auckland' },
      tenantFields,
      tenantHooks: {
        beforeDelete: [
          refuseDeleteWhileOrdered({ field: 'tenant', noun: 'tenant' }),
          refuseDeleteWhileInCreditLedger({ field: 'tenant', noun: 'tenant' }),
        ],
      },
      userFields,
    })
    payload = harness.payload
    const { tenantA, tenantB } = harness
    // PJ-51: the emails are real; only the transport is a spy.
    ;(payload.config as { custom?: Record<string, unknown> }).custom = {
      ...payload.config.custom,
      payloadJobs: {
        email: { events: emailEvents, logSlug: 'email-log', settingsSlug: 'job-board-settings', templatesSlug: 'email-templates', tenancy: 'multi', tenantsSlug: 'tenants' },
      },
    }
    ;(payload as { sendEmail: unknown }).sendEmail = async (message: { subject: string; to: string }) => {
      mailed.push({ subject: message.subject, to: message.to })
    }

    orgs.brew = await org(tenantA.id, 'Brew')
    orgs.bank = await org(tenantA.id, 'Bank')
    orgs.shop = await org(tenantB.id, 'Shop')

    const employer = (tenant: number): User['tenants'] => [{ role: 'employer', tenant }]
    users.owner = await makeUser('owner', employer(tenantA.id), { organisation: orgs.brew.id, organisationRole: 'owner' })
    users.member = await makeUser('member', employer(tenantA.id), { organisation: orgs.brew.id, organisationRole: 'member' })
    users.buyer = await makeUser('buyer', employer(tenantA.id), { canBuy: true, organisation: orgs.brew.id, organisationRole: 'member' })
    users.noCredits = await makeUser('no-credits', employer(tenantA.id), {
      organisation: orgs.brew.id,
      organisationRole: 'member',
      useCredits: false,
    })
    users.stranger = await makeUser('stranger', employer(tenantA.id), { organisation: orgs.bank.id, organisationRole: 'owner' })
    users.ownerB = await makeUser('owner-b', employer(tenantB.id), { organisation: orgs.shop.id, organisationRole: 'owner' })
    users.seeker = await makeUser('seeker', [{ role: 'seeker', tenant: tenantA.id }], { organisation: orgs.brew.id })

    category = (await payload.create({ collection: 'job-categories', data: { name: 'Tourism', slug: 'tourism', tenant: tenantA.id }, ...system })) as Doc
    otherCategory = (await payload.create({ collection: 'job-categories', data: { name: 'Finance', slug: 'finance', tenant: tenantA.id }, ...system })) as Doc
    categoryB = (await payload.create({ collection: 'job-categories', data: { name: 'Retail', slug: 'retail', tenant: tenantB.id }, ...system })) as Doc

    const plan = async (tenant: number, data: Record<string, unknown>) =>
      (await payload.create({ collection: 'plans', data: { durationDays: 45, jobCredits: 1, tenant, ...data }, ...system })) as Doc
    plans.regular = await plan(tenantA.id, { key: 'regular-listing', name: 'Regular', price: 3900 })
    plans.pack = await plan(tenantA.id, { jobCredits: 5, key: 'job-pack-5', name: '5 Job Pack', price: 17500 })
    plans.free = await plan(tenantA.id, { key: 'volunteer', name: 'Volunteer', price: 0 })
    plans.finance = await plan(tenantA.id, { allowedJobCategories: [otherCategory.id], key: 'finance-only', name: 'Finance only', price: 1000 })
    plans.archived = await plan(tenantA.id, { key: 'old', name: 'Old', price: 100, status: 'archived' })
    plans.b = await plan(tenantB.id, { key: 'regular-listing', name: 'Regular', price: 5000 })
    plans.packB = await plan(tenantB.id, { jobCredits: 5, key: 'job-pack-5', name: '5 Job Pack', price: 17500 })

    enhanced = (await payload.create({
      collection: 'add-ons',
      data: { durationDays: 30, key: 'enhanced', name: 'Enhanced', placement: 'featured-in-listings', price: 2000, tenant: tenantA.id },
      ...system,
    })) as Doc
    await payload.create({ collection: 'coupons', data: { amount: 1900, code: 'LINKPS', discountType: 'flat', tenant: tenantA.id }, ...system })
    await payload.create({ collection: 'coupons', data: { amount: 500, code: 'ONCE', discountType: 'flat', maxUses: 1, tenant: tenantA.id }, ...system })
    await payload.create({ collection: 'coupons', data: { active: false, amount: 500, code: 'OLD', discountType: 'flat', tenant: tenantA.id }, ...system })
    await payload.create({ collection: 'coupons', data: { amount: 500, code: 'BONLY', discountType: 'flat', tenant: tenantB.id }, ...system })

    const { key, keyHash } = await generateSiteKey()
    await payload.create({ collection: 'site-keys', data: { keyHash, label: 'A', tenant: tenantA.id }, ...system })
    siteKeyA = key
  }, 120_000)

  afterAll(async () => {
    await harness?.destroy()
  })

  describe('job actions (PJ-33)', () => {
    // eslint-disable-next-line unicorn/consistent-function-scoping
    const actionArgs = async (user: null | User, listing: Doc) => ({
      jobId: listing.id,
      payload,
      req: await reqFor(user),
      slugs: DEFAULT_PAYLOAD_JOBS_SLUGS,
      tenantScoped: true,
      tenantsSlug: 'tenants',
      user,
    })

    it('ends a published job early, logs the employer, and never refunds its credit @S-044', async () => {
      await giveCredits(orgs.brew, 1)
      await payload.update({ collection: 'organisations', data: { trusted: true } as never, id: orgs.brew.id, ...system })
      const listing = await job(orgs.brew)
      await checkout(users.owner, { jobId: listing.id, useCredit: true })
      expect((await ledger(orgs.brew)).filter((row) => String(row.job) === String(listing.id)).map((row) => row.delta)).toEqual([-1])

      const result = await endJobEarly(await actionArgs(users.owner, await read('jobs', listing.id)))
      expect(result.job.status).toBe('expired')
      expect((await ledger(orgs.brew)).filter((row) => String(row.job) === String(listing.id)).map((row) => row.delta)).toEqual([-1])
      expect((result.job.log as Doc[]).at(-1)).toMatchObject({ actor: 'employer', from: 'published', note: 'Ended early by employer', to: 'expired' })
      await payload.update({ collection: 'organisations', data: { trusted: false } as never, id: orgs.brew.id, ...system })
    })

    it('cancels a pending job and refunds its reserved credit exactly once @S-044 @S-097', async () => {
      await giveCredits(orgs.brew, 1)
      await payload.update({ collection: 'tenants', data: { jobPublication: { ...DEFAULT_PUBLICATION_SETTINGS, moderation: 'always' } } as never, id: harness.tenantA.id, ...system })
      const listing = await job(orgs.brew)
      const checkedOut = await checkout(users.owner, { jobId: listing.id, useCredit: true })
      expect(checkedOut.job.status).toBe('pending')
      expect((await ledger(orgs.brew)).filter((row) => String(row.job) === String(listing.id)).map((row) => row.delta)).toEqual([-1])

      const cancelled = await cancelJob(await actionArgs(users.owner, await read('jobs', listing.id)))
      expect(cancelled.job.status).toBe('cancelled')
      expect((cancelled.job.log as Doc[]).at(-1)).toMatchObject({ actor: 'employer', from: 'pending', note: 'Cancelled before publication', to: 'cancelled' })
      expect((await ledger(orgs.brew)).filter((row) => String(row.job) === String(listing.id)).map((row) => row.delta)).toEqual([-1, 1])
      await expect(cancelJob(await actionArgs(users.owner, await read('jobs', listing.id)))).rejects.toMatchObject({ code: 'invalid_status' })
      expect((await ledger(orgs.brew)).filter((row) => String(row.job) === String(listing.id)).map((row) => row.delta)).toEqual([-1, 1])
      await payload.update({ collection: 'tenants', data: { jobPublication: DEFAULT_PUBLICATION_SETTINGS } as never, id: harness.tenantA.id, ...system })
    })

    it('cancels a held job and its order together, for a member without purchase rights @S-044', async () => {
      const listing = await job(orgs.brew)
      const held = await checkout(users.member, { jobId: listing.id })
      expect(held).toMatchObject({ order: { status: 'waiting_for_purchase' }, waitingForPurchase: true })
      expect((await read('jobs', listing.id)).status).toBe('waiting_for_purchase')

      const cancelled = await cancelJob(await actionArgs(users.member, await read('jobs', listing.id)))
      expect(cancelled.job.status).toBe('cancelled')
      expect((await read('jobs', listing.id)).status).toBe('cancelled')
      expect((await read('orders', held.order.id as number)).status).toBe('cancelled')

      // A second cancel is refused and leaves both as they are.
      await expect(cancelJob(await actionArgs(users.member, await read('jobs', listing.id)))).rejects.toMatchObject({ code: 'invalid_status' })
      expect((await read('orders', held.order.id as number)).status).toBe('cancelled')
    })

    it('lets staff end a job early only while their tenant allows it, per tenant @S-044', async () => {
      const setting = (tenant: number, allowEndEarly: boolean | undefined) =>
        payload.update({ collection: 'tenants', data: { jobPublication: { ...DEFAULT_PUBLICATION_SETTINGS, allowEndEarly } } as never, id: tenant, ...system })
      try {
        await setting(harness.tenantA.id, false)
        const listing = await job(orgs.brew, { status: 'published' })
        await expect(endJobEarly(await actionArgs(users.owner, listing))).rejects.toMatchObject({ code: 'end_early_disabled', status: 403 })
        await expect(endJobEarly(await actionArgs(harness.tenantAdminA as User, listing))).rejects.toMatchObject({ code: 'end_early_disabled' })
        // The setting is not a way to probe: a stranger still gets not-found.
        await expect(endJobEarly(await actionArgs(users.stranger, listing))).rejects.toMatchObject({ code: 'not_found' })
        expect((await read('jobs', listing.id)).status).toBe('published')

        // Another tenant's setting is its own: tenant B is untouched by tenant A's switch.
        const otherTenantJob = await job(orgs.shop, { categories: [categoryB.id], status: 'published', tenant: harness.tenantB.id })
        expect((await endJobEarly(await actionArgs(users.ownerB, otherTenantJob))).job.status).toBe('expired')

        await setting(harness.tenantA.id, true)
        expect((await endJobEarly(await actionArgs(users.owner, listing))).job.status).toBe('expired')
      } finally {
        await payload.update({ collection: 'tenants', data: { jobPublication: DEFAULT_PUBLICATION_SETTINGS } as never, id: harness.tenantA.id, ...system })
      }
    })

    it('refuses cross-organisation actions, ends of non-live jobs, and relisting non-expired jobs @S-044', async () => {
      const draft = await job(orgs.brew)
      await expect(cancelJob(await actionArgs(users.stranger, draft))).rejects.toMatchObject({ code: 'not_found' })
      await expect(endJobEarly(await actionArgs(users.owner, draft))).rejects.toMatchObject({ code: 'invalid_status' })
      await expect(relistJob(await actionArgs(users.owner, draft))).rejects.toMatchObject({ code: 'invalid_status' })
      const expired = { ...draft, status: 'expired' }
      await expect(relistJob(await actionArgs(users.stranger, expired))).rejects.toMatchObject({ code: 'not_found' })
      await expect(cancelJob(await actionArgs(null, draft))).rejects.toMatchObject({ code: 'not_found' })
    })

    it('allows only members of the organisation and managers of the job tenant @S-044', async () => {
      const listing = await job(orgs.brew, { status: 'published' })
      const managerArgs = await actionArgs(harness.tenantAdminA as User, listing)
      expect((await endJobEarly(managerArgs)).job.status).toBe('expired')

      const otherTenantJob = await job(orgs.shop, { categories: [categoryB.id], tenant: harness.tenantB.id })
      await expect(cancelJob(await actionArgs(harness.tenantAdminA as User, otherTenantJob))).rejects.toMatchObject({ code: 'not_found' })
    })

    it('lets a tenant-admin who belongs to an organisation relist another organisation’s job @S-043 @S-044', async () => {
      const adminWithOrganisation = await makeUser(
        'admin-with-organisation',
        [{ role: 'tenant-admin', tenant: harness.tenantA.id }],
        { organisation: orgs.bank.id, organisationRole: 'owner' },
      )
      const listing = await job(orgs.brew, { plan: plans.regular.id, status: 'published' })
      const req = await reqFor(adminWithOrganisation)
      req.context[JOB_SYSTEM_CONTEXT] = true
      await payload.update({ collection: 'jobs', data: { status: 'expired' } as never, id: listing.id, overrideAccess: true, req })
      delete req.context[JOB_SYSTEM_CONTEXT]

      const result = await relistJob(await actionArgs(adminWithOrganisation, await read('jobs', listing.id)))
      expect(result.job).toMatchObject({ status: 'draft', organisation: orgs.brew.id, plan: plans.regular.id, title: listing.title })
    })

    it('exposes the three CMS action endpoints @S-043 @S-044', async () => {
      const endpoints = jobActionEndpoints()
      expect(endpoints.map(({ method, path }) => `${method} ${path}`)).toEqual([
        'post /:id/end-early',
        'post /:id/cancel',
        'post /:id/relist',
      ])
      const listing = await job(orgs.brew)
      const endpoint = endpoints.find(({ path }) => path === '/:id/cancel')!
      const req = await createPayloadRequest({
        payload,
        req: { headers: new Headers(), routeParams: { id: String(listing.id) } } as never,
        user: users.owner as never,
      })
      const response = (await endpoint.handler(req)) as Response
      expect(response.status).toBe(200)
      expect((await read('jobs', listing.id)).status).toBe('cancelled')
    })

    it('duplicates an expired job as a draft and logs the relist in organisation history @S-043 @S-044', async () => {
      const listing = await job(orgs.brew, { plan: plans.regular.id, status: 'published' })
      const req = await reqFor(users.owner)
      req.context[JOB_SYSTEM_CONTEXT] = true
      await payload.update({ collection: 'jobs', data: { status: 'expired' } as never, id: listing.id, overrideAccess: true, req })
      delete req.context[JOB_SYSTEM_CONTEXT]

      const result = await relistJob(await actionArgs(users.owner, await read('jobs', listing.id)))
      expect(result.job).toMatchObject({ status: 'draft', title: listing.title, organisation: orgs.brew.id, plan: plans.regular.id })
      expect(result.job.id).not.toBe(listing.id)
      expect(result.checkoutUrl).toBe(`/api/tenants/${harness.tenantA.slug}/account/checkout`)
      expect(result.checkoutInput).toEqual({ jobId: result.job.id, planId: plans.regular.id })
      expect((await read('jobs', listing.id)).status).toBe('expired')
      expect(((await read('jobs', listing.id)).log as Doc[]).at(-1)).toMatchObject({ event: 'status', note: `Relisted as job ${result.job.id}` })
      const history = await organisationHistory({ organisation: orgs.brew.id, payload })
      expect(history.entries.some((entry) => entry.event === 'relisted' && String(entry.job?.id) === String(listing.id))).toBe(true)
    })
  })

  describe('emails', () => {
    it('sends ONE job-submitted email with the order details, one to the admin, and nothing for the order @S-380 @S-039', async () => {
      const listing = await job(orgs.brew)
      mailed.length = 0

      const result = await checkout(users.owner, { jobId: listing.id })

      expect(result.order.status).toBe('invoiced')
      expect(mailed.map((mail) => mail.to).sort()).toEqual([users.owner.email, 'admin-a@site.test'].sort())
      expect(mailed.find((mail) => mail.to === users.owner.email)?.subject).toContain(String(listing.title))
      // The order it created is told by the job email, not a second one.
      expect(mailed.some((mail) => /order/i.test(mail.subject) && mail.to === users.owner.email)).toBe(false)
      // A repeated identical checkout returns the first order and emails no one.
      mailed.length = 0
      await checkout(users.owner, { jobId: listing.id })
      expect(mailed).toEqual([])
    })

    it('sends nothing for a checkout that fails and rolls back @S-380', async () => {
      const listing = await job(orgs.brew)
      mailed.length = 0

      await expect(
        checkoutJob({
          options: { registry: failingRegistry() },
          input: { addOnIds: [], closeDate: null, couponCode: null, planId: plans.regular.id, useCredit: false, jobId: listing.id },
          payload,
          req: await reqFor(users.owner),
          tenantID: harness.tenantA.id,
          user: users.owner,
        }),
      ).rejects.toThrow()
      expect(mailed).toEqual([])
    })
  })

  describe('pricing and orders', () => {
    it('prices the plan, add-ons and coupon on the server and invoices one order @S-152', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { addOnIds: [enhanced.id], couponCode: ' linkps ', jobId: listing.id })

      expect(result.created).toBe(true)
      expect(result.waitingForPurchase).toBe(false)
      // 3900 + 2000 − 1900, all from the database; VUV has no minor units.
      expect(result.order).toMatchObject({
        currency: 'VUV',
        discount: 1900,
        paymentMethod: 'invoice',
        paymentProvider: 'invoice',
        reference: `INV-${result.order.id}`,
        status: 'invoiced',
        subtotal: 5900,
        tax: 0,
        total: 4000,
      })

      const order = await read('orders', result.order.id as number)
      expect(order.organisation).toBe(orgs.brew.id)
      expect(order.couponCode).toBe('LINKPS')
      expect(order.quote.version).toBe(1)
      expect(order.createdBy).toMatchObject({ value: users.owner.id })
      expect(order.log.map((entry: Doc) => entry.event)).toEqual(['created', 'status'])

      const after = await read('jobs', listing.id)
      expect(after).toMatchObject({ order: order.id, plan: plans.regular.id, status: 'pending' })
      const coupon = (await payload.find({ collection: 'coupons', where: { code: { equals: 'LINKPS' } }, ...system })).docs[0] as Doc
      expect(coupon.useCount).toBe(1)
    })

    it('creates an invoiced order for the organisation with one line per plan and add-on @S-094', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { addOnIds: [enhanced.id], jobId: listing.id })

      const order = await read('orders', result.order.id as number)
      expect(order).toMatchObject({ organisation: orgs.brew.id, paymentMethod: 'invoice', status: 'invoiced' })
      expect(order.quote.lines.map((line: Doc) => [line.kind, line.name, line.amount])).toEqual([
        ['plan', 'Regular', 3900],
        ['add-on', 'Enhanced', 2000],
      ])
      expect(order.subtotal).toBe(5900)
      // Card payment is not offered: the order never goes through a provider.
      expect(order.paymentProvider).toBe('invoice')
    })

    it('ignores any amount the client sends; the price comes from the plan @S-152', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { jobId: listing.id, total: 1, price: 1 } as never)
      expect(result.order.total).toBe(3900)
    })

    it('creates one order however often the same checkout is submitted, even at once @S-152', async () => {
      const listing = await job(orgs.brew)
      const results = await Promise.all([1, 2, 3].map(() => checkout(users.owner, { jobId: listing.id })))

      expect(results.filter((result) => result.created)).toHaveLength(1)
      expect(new Set(results.map((result) => result.order.id)).size).toBe(1)
      expect(await ordersOf(listing.id)).toHaveLength(1)

      const again = await checkout(users.owner, { jobId: listing.id })
      expect(again).toMatchObject({ created: false, order: { id: results[0].order.id, status: 'invoiced' } })
    })

    it('refuses a different checkout for a job whose order is still open, and allows one after it is cancelled @S-152', async () => {
      const listing = await job(orgs.brew)
      const first = await checkout(users.owner, { jobId: listing.id })
      await expect(checkout(users.owner, { addOnIds: [enhanced.id], jobId: listing.id })).rejects.toSatisfy(refused('already_checked_out'))

      await payload.update({ collection: 'orders', data: { status: 'cancelled' }, id: first.order.id, ...system })
      const second = await checkout(users.owner, { addOnIds: [enhanced.id], jobId: listing.id })
      expect(second.created).toBe(true)
      expect(second.order.id).not.toBe(first.order.id)
      expect(second.order.total).toBe(5900)
    })

    it('makes a zero total a free order, paid at once @S-152', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.member, { jobId: listing.id, planId: plans.free.id })
      expect(result.order).toMatchObject({ paymentMethod: 'free', paymentProvider: null, status: 'paid', total: 0 })
      expect((await read('orders', result.order.id as number)).paidAt).toBeTruthy()
    })

    it('applies the plan’s job restrictions and refuses archived plans @S-152', async () => {
      const listing = await job(orgs.brew)
      await expect(checkout(users.owner, { jobId: listing.id, planId: plans.finance.id })).rejects.toSatisfy(
        (error) => error instanceof CheckoutError && error.code === 'pricing_error' && error.detail?.pricing === 'job_not_allowed',
      )
      await expect(checkout(users.owner, { jobId: listing.id, planId: plans.archived.id })).rejects.toSatisfy(
        (error) => error instanceof CheckoutError && error.detail?.pricing === 'plan_archived',
      )
      expect(await ordersOf(listing.id)).toHaveLength(0)
    })

    it('offers only the active plans the job’s category allows, and refuses a stranger @S-036', async () => {
      const listing = await job(orgs.brew)
      const offered = async (user: null | User, jobId: number) =>
        (await eligiblePlansForJob({ jobId, options, payload, req: await reqFor(user), tenantID: harness.tenantA.id, user })).map((doc) => doc.id)

      const ids = await offered(users.owner, listing.id)
      expect(ids).toEqual(expect.arrayContaining([plans.regular.id, plans.pack.id, plans.free.id]))
      expect(ids).not.toContain(plans.finance.id) // other category
      expect(ids).not.toContain(plans.archived.id)
      expect(ids).not.toContain(plans.b.id) // other tenant

      const finance = await job(orgs.brew, { categories: [otherCategory.id] })
      const financeIds = await offered(users.owner, finance.id)
      expect(financeIds).toContain(plans.finance.id)
      expect(financeIds).toContain(plans.regular.id)

      await expect(offered(users.stranger, listing.id)).rejects.toSatisfy(refused('not_found'))
    })

    it('refuses a coupon that is unknown, inactive, used up or from another tenant, and charges nothing @S-037', async () => {
      const listing = await job(orgs.brew)
      for (const couponCode of ['NOPE', 'OLD', 'BONLY']) {
        await expect(checkout(users.owner, { couponCode, jobId: listing.id })).rejects.toSatisfy(refused('coupon_invalid'))
      }
      await checkout(users.owner, { couponCode: 'ONCE', jobId: (await job(orgs.brew)).id })
      await expect(checkout(users.owner, { couponCode: 'ONCE', jobId: listing.id })).rejects.toSatisfy(
        (error) => error instanceof CheckoutError && error.code === 'coupon_invalid' && error.detail?.reason === 'used-up',
      )
      expect(await ordersOf(listing.id)).toHaveLength(0)
    })

    it('never lets a limited coupon be used past its limit by simultaneous checkouts @S-037', async () => {
      await payload.create({ collection: 'coupons', data: { amount: 100, code: 'RACE', discountType: 'flat', maxUses: 1, tenant: harness.tenantA.id }, ...system })
      const brewJob = await job(orgs.brew)
      const bankJob = await job(orgs.bank)
      const settled = await Promise.allSettled([
        checkout(users.owner, { couponCode: 'RACE', jobId: brewJob.id }),
        checkout(users.stranger, { couponCode: 'RACE', jobId: bankJob.id }),
      ])
      expect(settled.filter((entry) => entry.status === 'fulfilled')).toHaveLength(1)
      const coupon = (await payload.find({ collection: 'coupons', where: { code: { equals: 'RACE' } }, ...system })).docs[0] as Doc
      expect(coupon.useCount).toBe(1)
    })

    it('previews the same price without writing anything @S-152', async () => {
      const listing = await job(orgs.brew)
      const preview = await previewCheckout({ options,
        input: { addOnIds: [enhanced.id], closeDate: null, couponCode: 'LINKPS', jobId: listing.id, planId: plans.regular.id, useCredit: false },
        payload,
        req: await reqFor(users.member),
        tenantID: harness.tenantA.id,
        user: users.member,
      })
      expect(preview).toMatchObject({ needsApproval: true, paymentMethod: 'invoice', quote: { total: 4000 } })
      expect(await ordersOf(listing.id)).toHaveLength(0)
    })
  })

  describe('what a member may do with credits and purchases @S-099', () => {
    const preview = async (user: User, listing: Doc, useCredit = false) =>
      previewCheckout({
        input: { addOnIds: [], closeDate: null, couponCode: null, jobId: listing.id, planId: plans.regular.id, useCredit },
        options,
        payload,
        req: await reqFor(user),
        tenantID: harness.tenantA.id,
        user,
      })

    it('offers the credit balance without being asked, only to someone the owner let use credits', async () => {
      const organisation = await org(harness.tenantA.id, 'Offerco')
      const listing = await job(organisation)
      await giveCredits(organisation, 3)
      const owner = await makeUser('offer-owner', [{ role: 'employer', tenant: harness.tenantA.id }], { organisation: organisation.id, organisationRole: 'owner' })
      const member = await makeUser('offer-member', [{ role: 'employer', tenant: harness.tenantA.id }], { organisation: organisation.id, organisationRole: 'member' })
      const blocked = await makeUser('offer-blocked', [{ role: 'employer', tenant: harness.tenantA.id }], { organisation: organisation.id, organisationRole: 'member', useCredits: false })

      // Nobody asked to use a credit, so the price is the cash price; the page can still offer it.
      for (const user of [owner, member]) {
        const quoted = await preview(user, listing)
        expect(quoted.creditBalance).toBe(3)
        expect(quoted.quote.credits).toMatchObject({ available: 0, used: 0 })
        expect(quoted.quote.total).toBe(3900)
      }
      // A member the owner switched off sees no credit to use.
      expect((await preview(blocked, listing)).creditBalance).toBe(0)
      await expect(preview(blocked, listing, true)).rejects.toSatisfy(refused('forbidden'))
      // Asking for it uses one.
      expect((await preview(member, listing, true)).quote.credits).toMatchObject({ available: 3, used: 1 })
    })

    it('lets each member do exactly what the owner allowed: use credits, buy, both or neither', async () => {
      const organisation = await org(harness.tenantA.id, 'Rightsco')
      await giveCredits(organisation, 5)
      const make = (name: string, extra: Record<string, unknown>) =>
        makeUser(name, [{ role: 'employer', tenant: harness.tenantA.id }], { organisation: organisation.id, organisationRole: 'member', ...extra })
      const both = await make('rights-both', { canBuy: true })
      const creditsOnly = await make('rights-credits', {})
      const buyOnly = await make('rights-buy', { canBuy: true, useCredits: false })
      const neither = await make('rights-neither', { useCredits: false })

      // Credits only: a credit pays, but a cash purchase waits for the owner.
      const withCredit = await checkout(creditsOnly, { jobId: (await job(organisation)).id, useCredit: true })
      expect(withCredit.order).toMatchObject({ paymentMethod: 'credit', status: 'paid' })
      expect((await checkout(creditsOnly, { jobId: (await job(organisation)).id })).waitingForPurchase).toBe(true)

      // Buy only: invoiced at once, and no credit.
      expect((await checkout(buyOnly, { jobId: (await job(organisation)).id })).order.status).toBe('invoiced')
      await expect(checkout(buyOnly, { jobId: (await job(organisation)).id, useCredit: true })).rejects.toSatisfy(refused('forbidden'))

      // Both: either way.
      expect((await checkout(both, { jobId: (await job(organisation)).id, useCredit: true })).order.paymentMethod).toBe('credit')
      expect((await checkout(both, { jobId: (await job(organisation)).id })).order.status).toBe('invoiced')

      // Neither: can only ask the owner, and cannot use a credit.
      expect((await checkout(neither, { jobId: (await job(organisation)).id })).waitingForPurchase).toBe(true)
      await expect(checkout(neither, { jobId: (await job(organisation)).id, useCredit: true })).rejects.toSatisfy(refused('forbidden'))
    })
  })

  describe('close date', () => {
    it('stores the chosen close date and refuses one past the plan’s maximum @S-031', async () => {
      const listing = await job(orgs.brew)
      const tooLate = new Date(Date.now() + 50 * DAY).toISOString().slice(0, 10)
      await expect(checkout(users.owner, { closeDate: tooLate, jobId: listing.id })).rejects.toSatisfy(refused('close_date_invalid'))
      await expect(checkout(users.owner, { closeDate: '2020-01-01', jobId: listing.id })).rejects.toSatisfy(refused('close_date_invalid'))

      const inTen = new Date(Date.now() + 10 * DAY).toISOString().slice(0, 10)
      const result = await checkout(users.owner, { closeDate: inTen, jobId: listing.id })
      // The end of that day in Vanuatu (UTC+11).
      expect(result.job.expiresAt).toBe(new Date(`${inTen}T23:59:59.999+11:00`).toISOString())

      // Publishing keeps the chosen date, which is inside the plan's 45 days.
      const published = (await payload.update({ collection: 'jobs', data: { status: 'published' }, id: listing.id, ...system })) as Doc
      expect(published.expiresAt).toBe(result.job.expiresAt)
    })

    it('runs for the plan’s full duration when no close date is chosen @S-031', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { jobId: listing.id })
      expect(result.job.expiresAt).toBeNull()
      const published = (await payload.update({ collection: 'jobs', data: { status: 'published' }, id: listing.id, ...system })) as Doc
      // The end of the local day (Vanuatu) 45 days after publishing, not 45 x 24 hours (PJ-32).
      expect(published.expiresAt).toBe(endOfLocalDayAfter(Date.parse(published.publishedAt), 45, 'Pacific/Efate'))
    })
  })

  describe('credits', () => {
    it('pays a listing with a credit, recorded against its order @S-038', async () => {
      const organisation = await org(harness.tenantA.id, 'Creditco')
      const owner = await makeUser('credit-owner', [{ role: 'employer', tenant: harness.tenantA.id }], {
        organisation: organisation.id,
        organisationRole: 'owner',
      })
      await giveCredits(organisation, 2)
      const listing = await job(organisation)

      const result = await checkout(owner, { jobId: listing.id, useCredit: true })
      expect(result.order).toMatchObject({ discount: 3900, paymentMethod: 'credit', status: 'paid', total: 0 })
      expect(result.credits).toMatchObject({ balance: 1, used: 1 })
      const used = (await ledger(organisation)).filter((row) => row.reason === 'used')
      expect(used).toHaveLength(1)
      expect(used[0]).toMatchObject({ delta: -1, job: listing.id, order: result.order.id })

      // A repeat spends nothing more.
      expect(await checkout(owner, { jobId: listing.id, useCredit: true })).toMatchObject({ created: false })
      expect(await balanceFor({ organisation: organisation.id, payload })).toBe(1)
    })

    it('uses the credit for the plan and invoices the add-ons @S-038', async () => {
      const organisation = await org(harness.tenantA.id, 'Mixco')
      const owner = await makeUser('mix-owner', [{ role: 'employer', tenant: harness.tenantA.id }], {
        organisation: organisation.id,
        organisationRole: 'owner',
      })
      await giveCredits(organisation, 1)
      const result = await checkout(owner, { addOnIds: [enhanced.id], jobId: (await job(organisation)).id, useCredit: true })
      expect(result.order).toMatchObject({ paymentMethod: 'invoice', status: 'invoiced', total: 2000 })
      expect(result.credits).toMatchObject({ balance: 0, used: 1 })
    })

    it('charges cash when the organisation has no credit, and refuses a member who may not use credits @S-038', async () => {
      const organisation = await org(harness.tenantA.id, 'Emptyco')
      const owner = await makeUser('empty-owner', [{ role: 'employer', tenant: harness.tenantA.id }], {
        organisation: organisation.id,
        organisationRole: 'owner',
      })
      const result = await checkout(owner, { jobId: (await job(organisation)).id, useCredit: true })
      expect(result.order).toMatchObject({ paymentMethod: 'invoice', total: 3900 })

      await expect(checkout(users.noCredits, { jobId: (await job(orgs.brew)).id, useCredit: true })).rejects.toSatisfy(refused('forbidden'))
    })

    it('waits for payment for a pack’s credits, then grants them and uses one for the job @S-154 @S-210', async () => {
      const organisation = await org(harness.tenantA.id, 'Packco')
      const owner = await makeUser('pack-owner', [{ role: 'employer', tenant: harness.tenantA.id }], {
        organisation: organisation.id,
        organisationRole: 'owner',
      })
      const listing = await job(organisation)
      const result = await checkout(owner, { jobId: listing.id, planId: plans.pack.id })

      // Tenant A never set the option: the old site's rule applies, so the invoice grants nothing.
      expect(result.order).toMatchObject({ paymentMethod: 'invoice', status: 'invoiced', total: 17500 })
      expect(result.credits).toEqual({ balance: 0, granted: 0, used: 0 })
      expect(await ledger(organisation)).toEqual([])
      // Only the job waits on its own rule; that says nothing about the pack.
      expect((await read('jobs', listing.id)).status).toBe('pending')

      // Marking the order paid (staff, a provider or the Xero sync, PJ-118) grants and spends.
      await payload.update({ collection: 'orders', data: { status: 'paid' }, id: result.order.id, ...system })
      expect((await ledger(organisation)).map((row) => [row.reason, row.delta, row.order])).toEqual([
        ['bought', 5, result.order.id],
        ['used', -1, result.order.id],
      ])
      expect(await balanceFor({ organisation: organisation.id, payload })).toBe(4)

      // Marking it paid again grants nothing more.
      await payload.update({ collection: 'orders', data: { status: 'paid' }, id: result.order.id, ...system })
      expect(await balanceFor({ organisation: organisation.id, payload })).toBe(4)

      // The next job is paid from the pack.
      const next = await checkout(owner, { jobId: (await job(organisation)).id, useCredit: true })
      expect(next.order.paymentMethod).toBe('credit')
      expect(next.credits.balance).toBe(3)
    })

    it('grants nothing for a pack order cancelled before it is paid @S-210', async () => {
      const organisation = await org(harness.tenantA.id, 'Packcancel')
      const owner = await makeUser('pack-cancel-owner', [{ role: 'employer', tenant: harness.tenantA.id }], {
        organisation: organisation.id,
        organisationRole: 'owner',
      })
      const result = await checkout(owner, { jobId: (await job(organisation)).id, planId: plans.pack.id })
      await payload.update({ collection: 'orders', data: { status: 'cancelled' }, id: result.order.id, ...system })

      expect(await ledger(organisation)).toEqual([])
      expect(await balanceFor({ organisation: organisation.id, payload })).toBe(0)
    })

    it('grants a pack’s credits at invoicing on a site that chooses that @S-211', async () => {
      const listing = await job(orgs.shop, { categories: [] })
      const tenantALedgerBefore = (await ledger(orgs.brew)).length
      const result = await checkout(
        users.ownerB,
        { jobId: listing.id, planId: plans.packB.id },
        harness.tenantB.id,
      )

      expect(result.order).toMatchObject({ paymentMethod: 'invoice', status: 'invoiced', total: 17500 })
      expect(result.credits).toEqual({ balance: 4, granted: 5, used: 1 })
      expect((await ledger(orgs.shop)).map((row) => [row.reason, row.delta, row.order])).toEqual([
        ['bought', 5, result.order.id],
        ['used', -1, result.order.id],
      ])

      // The next job is paid from the pack, and tenant A's ledger is untouched by tenant B.
      const next = await checkout(
        users.ownerB,
        { jobId: (await job(orgs.shop, { categories: [] })).id, planId: plans.b.id, useCredit: true },
        harness.tenantB.id,
      )
      expect(next.order.paymentMethod).toBe('credit')
      expect(next.credits.balance).toBe(3)
      // Tenant B's pack touched only its own organisation's ledger.
      expect((await ledger(orgs.brew)).length).toBe(tenantALedgerBefore)
    })
  })

  describe('purchase rights', () => {
    it('lets a member who may buy check out directly @S-153', async () => {
      const result = await checkout(users.buyer, { jobId: (await job(orgs.brew)).id })
      expect(result).toMatchObject({ order: { status: 'invoiced' }, waitingForPurchase: false })
    })

    it('holds a member’s purchase for the owner, who approves it once @S-153 @S-100', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.member, { couponCode: 'LINKPS', jobId: listing.id })
      expect(result).toMatchObject({ order: { status: 'waiting_for_purchase', total: 2000 }, waitingForPurchase: true })
      expect((await read('jobs', listing.id)).status).toBe('waiting_for_purchase')

      const args = { orderId: result.order.id, payload, tenantID: harness.tenantA.id }
      await expect(approvePurchase({ options, ...args, req: await reqFor(users.member), user: users.member })).rejects.toSatisfy(refused('forbidden'))
      await expect(approvePurchase({ options, ...args, req: await reqFor(users.stranger), user: users.stranger })).rejects.toSatisfy(refused('not_found'))

      const coupon = async () => ((await payload.find({ collection: 'coupons', where: { code: { equals: 'LINKPS' } }, ...system })).docs[0] as Doc).useCount
      const usesBefore = await coupon()
      const approved = await approvePurchase({ options, ...args, req: await reqFor(users.owner), user: users.owner })
      expect(approved).toMatchObject({ created: true, order: { status: 'invoiced', total: 2000 } })
      expect(await coupon()).toBe(usesBefore + 1)
      // The default rule holds a new employer's job for a site manager (PJ-32).
      expect(approved.job.status).toBe('pending')

      const again = await approvePurchase({ options, ...args, req: await reqFor(users.owner), user: users.owner })
      expect(again.created).toBe(false)
      expect(await coupon()).toBe(usesBefore + 1)

      const order = await read('orders', result.order.id as number)
      expect(order.log.map((entry: Doc) => [entry.to, entry.actor])).toEqual([
        ['waiting_for_purchase', 'system'],
        ['pending', 'system'],
        ['invoiced', 'system'],
      ])
    })

    it('lets the owner decline a purchase, after which the job can be checked out again @S-153 @S-100', async () => {
      const listing = await job(orgs.brew)
      const held = await checkout(users.member, { jobId: listing.id })
      const declined = await declinePurchase({ options, orderId: held.order.id, payload, req: await reqFor(users.owner), tenantID: harness.tenantA.id, user: users.owner })
      expect(declined.status).toBe('cancelled')
      await expect(
        approvePurchase({ options, orderId: held.order.id, payload, req: await reqFor(users.owner), tenantID: harness.tenantA.id, user: users.owner }),
      ).rejects.toSatisfy(refused('order_not_waiting'))

      // The declined job is a draft again, with the move in its log.
      const back = await read('jobs', listing.id)
      expect(back.status).toBe('draft')
      expect(back.log.map((entry: Doc) => [entry.from, entry.to, entry.actor])).toEqual([
        [null, 'draft', 'system'],
        ['draft', 'waiting_for_purchase', 'system'],
        ['waiting_for_purchase', 'draft', 'system'],
      ])

      const bought = await checkout(users.owner, { jobId: listing.id })
      expect(bought.order.status).toBe('invoiced')
    })

    it('lets a member pay with a credit without buy rights @S-153', async () => {
      await giveCredits(orgs.brew, 1)
      const result = await checkout(users.member, { jobId: (await job(orgs.brew)).id, useCredit: true })
      expect(result).toMatchObject({ order: { paymentMethod: 'credit', status: 'paid' }, waitingForPurchase: false })
    })
  })

  describe('access and tenancy', () => {
    it('hides another organisation’s or tenant’s job, and refuses seekers @S-152', async () => {
      const listing = await job(orgs.brew)
      await expect(checkout(users.stranger, { jobId: listing.id })).rejects.toSatisfy(refused('not_found'))
      await expect(checkout(users.ownerB, { jobId: listing.id, planId: plans.b.id }, harness.tenantB.id)).rejects.toSatisfy(refused('not_found'))
      await expect(checkout(users.seeker, { jobId: listing.id })).rejects.toSatisfy(refused('not_found'))
      // The right organisation, but through the other tenant's site.
      await expect(checkout(users.owner, { jobId: listing.id }, harness.tenantB.id)).rejects.toSatisfy(refused('not_found'))
      expect(await ordersOf(listing.id)).toHaveLength(0)
    })

    it('refuses another tenant’s plan and add-on @S-152', async () => {
      const listing = await job(orgs.brew)
      await expect(checkout(users.owner, { jobId: listing.id, planId: plans.b.id })).rejects.toSatisfy(refused('not_found'))
    })

    it('lets a site manager check out any organisation’s job in their tenant, but not another tenant’s @S-152', async () => {
      const listing = await job(orgs.bank)
      const result = await checkout(harness.tenantAdminA as never, { jobId: listing.id })
      expect(result.order.status).toBe('invoiced')
      expect((await read('orders', result.order.id as number)).organisation).toBe(orgs.bank.id)

      const shopJob = await job(orgs.shop, { categories: [] })
      await expect(checkout(harness.tenantAdminA as never, { jobId: shopJob.id, planId: plans.b.id }, harness.tenantB.id)).rejects.toSatisfy(
        refused('not_found'),
      )
    })

    it('raises the order and invoice for a job a site manager posted for an organisation @S-046', async () => {
      const manager = await makeUser('poster', [{ role: 'tenant-admin', tenant: harness.tenantA.id }])
      const otherManager = await makeUser('poster-b', [{ role: 'tenant-admin', tenant: harness.tenantB.id }])
      const editor = await makeUser('poster-editor', [{ role: 'editor', tenant: harness.tenantA.id }])

      // The site manager posts it in the admin, under the organisation, as themselves.
      const posted = (await payload.create({
        collection: 'jobs',
        data: { categories: [category.id], organisation: orgs.bank.id, status: 'draft', tenant: harness.tenantA.id, title: 'Posted by staff' },
        overrideAccess: false,
        user: manager as never,
      })) as Doc
      expect((posted.organisation as Doc).id ?? posted.organisation).toBe(orgs.bank.id)
      expect(posted.order ?? null).toBeNull()

      const endpoint = raiseJobOrderEndpoint({ ...options, slugs: DEFAULT_PAYLOAD_JOBS_SLUGS })
      expect(endpoint).toMatchObject({ method: 'post', path: '/:id/invoice' })
      const call = async (user: null | User, id: number, body: unknown) => {
        const req = await createPayloadRequest({
          payload,
          req: { headers: new Headers(), json: async () => body, routeParams: { id: String(id) } } as never,
          user: user as never,
        })
        const response = (await endpoint.handler(req)) as Response
        return { body: (await response.json()) as Record<string, any>, status: response.status }
      }
      const input = { closeDate: null, planId: plans.regular.id }

      // Only the tenant's site managers: not an editor, the organisation's owner, another tenant's manager or a visitor.
      expect((await call(null, posted.id, input)).status).toBe(401)
      expect((await call(editor, posted.id, input)).status).toBe(404)
      expect((await call(users.stranger, posted.id, input)).status).toBe(404)
      expect((await call(otherManager, posted.id, input)).status).toBe(404)
      expect(await ordersOf(posted.id)).toHaveLength(0)

      const eventsBefore = orderEvents.length
      // An amount in the body is ignored: the plan is priced on the server.
      const first = await call(manager, posted.id, { ...input, total: 1, useCredit: true })
      expect(first.status).toBe(201)
      expect(first.body).toMatchObject({ created: true, order: { paymentMethod: 'invoice', status: 'invoiced', total: 3900 } })

      const [order] = await ordersOf(posted.id)
      expect(order).toMatchObject({ organisation: orgs.bank.id, status: 'invoiced', tenant: harness.tenantA.id, total: 3900 })
      expect((await read('jobs', posted.id)).order).toBe(order!.id)
      expect((await read('jobs', posted.id)).plan).toBe(plans.regular.id)
      // The invoice-sync adapters heard about it, as for any checkout, so Xero invoices the organisation.
      expect(orderEvents.length).toBeGreaterThan(eventsBefore)
      expect(orderEvents.some((event) => String(event.orderID) === String(order!.id) && event.kind === 'created')).toBe(true)
      // The organisation sees it in its own history.
      const history = await organisationHistory({ organisation: orgs.bank.id, payload })
      expect(history.entries.some((entry) => entry.kind === 'order' && String(entry.order?.id) === String(order!.id))).toBe(true)

      // Repeating it is the same order; a different plan is refused.
      expect((await call(manager, posted.id, input)).status).toBe(200)
      expect(await ordersOf(posted.id)).toHaveLength(1)
      expect((await call(manager, posted.id, { ...input, planId: plans.free.id })).body.error.code).toBe('already_checked_out')
      expect((await call(manager, posted.id, { planId: 'x y' })).body.error.code).toBe('invalid_request')
    })

    it('refuses jobs that are no longer drafts or pending @S-152', async () => {
      const live = await job(orgs.brew, { status: 'published' })
      await expect(checkout(users.owner, { jobId: live.id })).rejects.toSatisfy(refused('job_not_checkoutable'))
    })
  })

  describe('order events (PJ-57 invoice sync)', () => {
    const eventsFor = (orderID: number | string) =>
      orderEvents.filter((event) => String(event.orderID) === String(orderID)).map(({ from, kind, status }) => (from ? `${kind}:${from}>${status}` : `${kind}:${status}`))

    it('emits created then invoiced once per checkout, and nothing on a repeat @S-152', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { jobId: listing.id })
      expect(eventsFor(result.order.id)).toEqual(['created:pending', 'statusChanged:pending>invoiced'])
      await checkout(users.owner, { jobId: listing.id })
      expect(eventsFor(result.order.id)).toHaveLength(2)
    })

    it('emits nothing an invoice adapter would invoice until the owner approves a purchase request @S-153', async () => {
      const held = await checkout(users.member, { jobId: (await job(orgs.brew)).id })
      expect(eventsFor(held.order.id)).toEqual(['created:waiting_for_purchase'])
      await approvePurchase({ options, orderId: held.order.id, payload, req: await reqFor(users.owner), tenantID: harness.tenantA.id, user: users.owner })
      expect(eventsFor(held.order.id)).toEqual([
        'created:waiting_for_purchase',
        'statusChanged:waiting_for_purchase>pending',
        'statusChanged:pending>invoiced',
      ])
    })

    const outboxFor = async (orderID?: number | string) =>
      (await payload.find({ collection: 'outbox' as never, pagination: false, ...system, ...(orderID === undefined ? {} : { where: { orderID: { equals: String(orderID) } } }) })).docs

    it('tells adapters only after the transaction committed, and queues their durable work inside it @S-152', async () => {
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { jobId: listing.id })
      // When each handler ran, the order was already committed in its final state.
      expect(orderEvents.filter((event) => String(event.orderID) === String(result.order.id)).map((event) => event.committed)).toEqual([
        'invoiced',
        'invoiced',
      ])
      expect(await outboxFor(result.order.id)).toHaveLength(1)
    })

    it('leaves no event and no queued work when checkout fails after writing its order @S-152', async () => {
      const listing = await job(orgs.brew)
      const before = (await outboxFor()).length
      const eventsBefore = orderEvents.length
      await expect(
        checkoutJob({
          input: { addOnIds: [], closeDate: null, couponCode: null, jobId: listing.id, planId: plans.regular.id, useCredit: false },
          options: { registry: failingRegistry() },
          payload,
          req: await reqFor(users.owner),
          tenantID: harness.tenantA.id,
          user: users.owner,
        }),
      ).rejects.toSatisfy(refused('payment_failed'))

      expect(await ordersOf(listing.id)).toHaveLength(0)
      expect((await read('jobs', listing.id)).status).toBe('draft')
      expect(orderEvents.length).toBe(eventsBefore)
      expect((await outboxFor()).length).toBe(before)
    })

    it('leaves no event and no queued work when an approval fails after moving the order on @S-153', async () => {
      const held = await checkout(users.member, { jobId: (await job(orgs.brew)).id })
      const queued = (await outboxFor(held.order.id)).length
      await expect(
        approvePurchase({ options: { registry: failingRegistry() }, orderId: held.order.id, payload, req: await reqFor(users.owner), tenantID: harness.tenantA.id, user: users.owner }),
      ).rejects.toSatisfy(refused('payment_failed'))

      expect((await read('orders', held.order.id as number)).status).toBe('waiting_for_purchase')
      expect(eventsFor(held.order.id)).toEqual(['created:waiting_for_purchase'])
      expect((await outboxFor(held.order.id)).length).toBe(queued)
    })

    it('refuses an approval whose coupon was used up meanwhile, before writing anything @S-153', async () => {
      await payload.create({ collection: 'coupons', data: { amount: 100, code: 'LAST', discountType: 'flat', maxUses: 1, tenant: harness.tenantA.id }, ...system })
      const held = await checkout(users.member, { couponCode: 'LAST', jobId: (await job(orgs.brew)).id })
      // Another organisation takes the last use before the owner answers.
      await checkout(users.stranger, { couponCode: 'LAST', jobId: (await job(orgs.bank)).id })

      await expect(
        approvePurchase({ options, orderId: held.order.id, payload, req: await reqFor(users.owner), tenantID: harness.tenantA.id, user: users.owner }),
      ).rejects.toSatisfy((error) => error instanceof CheckoutError && error.code === 'coupon_unavailable' && /Decline this request/.test(error.message))
      expect((await read('orders', held.order.id as number)).status).toBe('waiting_for_purchase')
      expect(eventsFor(held.order.id)).toEqual(['created:waiting_for_purchase'])

      // The way out works: decline, then check out again at today's price.
      await declinePurchase({ options, orderId: held.order.id, payload, req: await reqFor(users.owner), tenantID: harness.tenantA.id, user: users.owner })
    })

    it('refuses an approval whose credit was spent meanwhile @S-153', async () => {
      const organisation = await org(harness.tenantA.id, 'Spentco')
      const member = await makeUser('spent-member', [{ role: 'employer', tenant: harness.tenantA.id }], { organisation: organisation.id, organisationRole: 'member' })
      const owner = await makeUser('spent-owner', [{ role: 'employer', tenant: harness.tenantA.id }], { organisation: organisation.id, organisationRole: 'owner' })
      await giveCredits(organisation, 1)
      // Credit for the plan, the add-on to be invoiced: the member must wait for the owner.
      const held = await checkout(member, { addOnIds: [enhanced.id], jobId: (await job(organisation)).id, useCredit: true })
      expect(held.waitingForPurchase).toBe(true)
      await checkout(owner, { jobId: (await job(organisation)).id, useCredit: true })

      await expect(
        approvePurchase({ options, orderId: held.order.id, payload, req: await reqFor(owner), tenantID: harness.tenantA.id, user: owner }),
      ).rejects.toSatisfy(refused('insufficient_credits'))
      expect((await read('orders', held.order.id as number)).status).toBe('waiting_for_purchase')
      expect(await balanceFor({ organisation: organisation.id, payload })).toBe(0)
    })

    it('reports free and credit orders as paid @S-152', async () => {
      const result = await checkout(users.member, { jobId: (await job(orgs.brew)).id, planId: plans.free.id })
      expect(eventsFor(result.order.id)).toEqual(['created:pending', 'statusChanged:pending>paid'])
    })
  })

  describe('account endpoints', () => {
    const endpoints = accountCheckoutEndpoints({ registry })
    const endpoint = (path: string) => endpoints.find((entry) => entry.path === `/:slug/account/${path}`)!

    const call = async (path: string, body: unknown, { key = siteKeyA, routeParams = {}, user = users.owner as null | User } = {}) => {
      const headers = new Headers({ 'content-type': 'application/json' })
      if (key) headers.set('x-site-key', key)
      const req = await createPayloadRequest({
        payload,
        req: { headers, json: async () => body, routeParams: { slug: harness.tenantA.slug, ...routeParams } } as never,
        user: user as never,
      })
      const response = (await endpoint(path).handler(req)) as Response
      return { body: (await response.json()) as Record<string, any>, status: response.status }
    }

    it('checks out with a site key and a signed-in employer, and repeats safely @S-152', async () => {
      const listing = await job(orgs.brew)
      const body = { addOnIds: [enhanced.id], jobId: listing.id, planId: plans.regular.id }

      const quoted = await call('checkout/quote', body)
      expect(quoted).toMatchObject({ body: { paymentMethod: 'invoice', quote: { total: 5900 } }, status: 200 })

      const first = await call('checkout', body)
      expect(first).toMatchObject({ body: { created: true, order: { status: 'invoiced', total: 5900 } }, status: 201 })
      const second = await call('checkout', body)
      expect(second).toMatchObject({ body: { created: false, order: { id: first.body.order.id } }, status: 200 })
    })

    it('refuses a missing site key, a signed-out caller and a bad body @S-152', async () => {
      const listing = await job(orgs.brew)
      const body = { jobId: listing.id, planId: plans.regular.id }
      expect((await call('checkout', body, { key: '' })).status).toBe(401)
      expect((await call('checkout', body, { user: null })).body.error.code).toBe('not_authenticated')
      expect((await call('checkout', { jobId: listing.id })).body.error.code).toBe('invalid_request')
      expect((await call('checkout', body, { user: users.stranger })).status).toBe(404)
    })

    it('lets the owner approve a purchase request through the endpoint @S-153', async () => {
      const listing = await job(orgs.brew)
      const held = await call('checkout', { jobId: listing.id, planId: plans.regular.id }, { user: users.member })
      expect(held.body.waitingForPurchase).toBe(true)

      const byMember = await call('orders/:id/approve', {}, { routeParams: { id: String(held.body.order.id) }, user: users.member })
      expect(byMember.status).toBe(403)
      const approved = await call('orders/:id/approve', {}, { routeParams: { id: String(held.body.order.id) } })
      expect(approved).toMatchObject({ body: { order: { status: 'invoiced' } }, status: 200 })
    })
  })
  describe('publication and approval (PJ-32)', () => {
    type Publication = Partial<{ moderation: string; newEmployerGoLive: string; trustOnApproval: boolean; trustedGoLive: string }>
    const setPublication = async (tenantID: number, jobPublication: Publication) => {
      // A group update keeps the fields it leaves out, so always send them all.
      const group = { ...DEFAULT_PUBLICATION_SETTINGS, ...jobPublication }
      await payload.update({ collection: 'tenants', data: { jobPublication: group } as never, id: tenantID, ...system })
    }
    const setTrusted = async (organisation: Doc, trusted: boolean) => {
      await payload.update({ collection: 'organisations', data: { trusted } as never, id: organisation.id, ...system })
    }
    const logOf = async (id: number) =>
      ((await read('jobs', id)).log as Doc[]).map((entry) => [entry.from, entry.to, entry.actor])
    const refusedApproval = (code: string) => (error: unknown) => error instanceof ApprovalError && error.code === code

    let admin: User
    let adminB: User
    beforeAll(async () => {
      admin = await makeUser('admin', [{ role: 'tenant-admin', tenant: harness.tenantA.id }])
      adminB = await makeUser('admin-b', [{ role: 'tenant-admin', tenant: harness.tenantB.id }])
    })

    const approve = async (user: null | User, jobId: number, tenantID: null | number = harness.tenantA.id) =>
      approveJob({ jobId, payload, req: await reqFor(user), slugs: DEFAULT_PAYLOAD_JOBS_SLUGS, tenantID, user })

    it('holds a new employer’s job for a site manager by default, and publishes a trusted one at once @S-192 @S-193 @S-040 @S-067', async () => {
      await setPublication(harness.tenantA.id, {})
      await setTrusted(orgs.brew, false)
      const held = await job(orgs.brew)
      const result = await checkout(users.owner, { jobId: held.id })
      expect(result.job.status).toBe('pending')
      expect(await logOf(held.id)).toEqual([[null, 'draft', 'system'], ['draft', 'pending', 'system']])

      await setTrusted(orgs.brew, true)
      const live = await job(orgs.brew)
      const liveResult = await checkout(users.owner, { jobId: live.id })
      // Invoiced, trusted, live on submit: published when the invoice was raised.
      expect(liveResult.order.status).toBe('invoiced')
      expect(liveResult.job.status).toBe('published')
      const stored = await read('jobs', live.id)
      expect(stored.publishedAt).toBeTruthy()
      // 45 days of the tenant's own days, ending at the end of a Vanuatu day.
      expect(stored.expiresAt).toBe(endOfLocalDayAfter(Date.parse(stored.publishedAt), 45, 'Pacific/Efate'))
      expect(await logOf(live.id)).toEqual([[null, 'draft', 'system'], ['draft', 'pending', 'system'], ['pending', 'published', 'system']])
      await setTrusted(orgs.brew, false)
    })

    it('follows another tenant’s settings, not this one’s @S-193 @S-041', async () => {
      await setPublication(harness.tenantA.id, { moderation: 'always' })
      await setTrusted(orgs.brew, true)
      const stays = await job(orgs.brew)
      expect((await checkout(users.owner, { jobId: stays.id })).job.status).toBe('pending')

      // Tenant B (no settings, generic defaults) is untouched by A's moderation.
      await setTrusted(orgs.shop, true)
      const other = await job(orgs.shop, { categories: [categoryB.id], tenant: harness.tenantB.id })
      const bought = await checkout(users.ownerB, { jobId: other.id, planId: plans.b.id }, harness.tenantB.id)
      expect(bought.job.status).toBe('published')
      await setPublication(harness.tenantA.id, {})
      await setTrusted(orgs.brew, false)
      await setTrusted(orgs.shop, false)
    })

    it('waits for the invoice to be paid when the tenant says so, then publishes @S-192', async () => {
      await setPublication(harness.tenantA.id, { trustedGoLive: 'after-payment' })
      await setTrusted(orgs.brew, true)
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { jobId: listing.id })
      expect(result.job.status).toBe('pending')

      await payload.update({ collection: 'orders', context: { orderSystem: true }, data: { status: 'paid' } as never, id: result.order.id as number, ...system })
      expect((await read('jobs', listing.id)).status).toBe('published')
      await setPublication(harness.tenantA.id, {})
      await setTrusted(orgs.brew, false)
    })

    it('releases a job waiting for payment when a site manager marks its order paid @S-095', async () => {
      await setPublication(harness.tenantA.id, { trustedGoLive: 'after-payment' })
      await setTrusted(orgs.brew, true)
      const listing = await job(orgs.brew)
      const result = await checkout(users.owner, { jobId: listing.id })
      expect(result.order.status).toBe('invoiced')
      expect((await read('jobs', listing.id)).status).toBe('pending')

      // The site manager's own edit, through access control: no system context.
      await payload.update({
        collection: 'orders',
        data: { status: 'paid' } as never,
        id: result.order.id as number,
        overrideAccess: false,
        user: admin as never,
      })

      const order = await read('orders', result.order.id as number)
      expect(order.status).toBe('paid')
      expect(order.paidAt).toBeTruthy()
      const released = await read('jobs', listing.id)
      expect(released.status).toBe('published')
      expect(released.publishedAt).toBeTruthy()
      await setPublication(harness.tenantA.id, {})
      await setTrusted(orgs.brew, false)
    })

    it('publishes on approval, trusts the organisation when the tenant turns that on, and logs the site manager @S-194 @S-041', async () => {
      await setPublication(harness.tenantA.id, { trustOnApproval: true })
      const listing = await job(orgs.brew)
      await checkout(users.owner, { jobId: listing.id })
      expect((await read('jobs', listing.id)).status).toBe('pending')

      const result = await approve(admin, listing.id)
      expect(result).toMatchObject({ changed: true, organisationTrusted: true, status: 'published' })
      expect((await read('organisations', orgs.brew.id)).trusted).toBe(true)

      const stored = await read('jobs', listing.id)
      expect(stored.log.at(-1)).toMatchObject({ actor: 'staff', by: admin.id, from: 'pending', to: 'published' })
      expect(stored.log.at(-1).note).toMatch(/Approved/)
      expect(stored.expiresAt).toBe(endOfLocalDayAfter(Date.parse(stored.publishedAt), 45, 'Pacific/Efate'))

      // Repeating does nothing and logs nothing.
      expect(await approve(admin, listing.id)).toMatchObject({ changed: false, status: 'published' })
      expect((await read('jobs', listing.id)).log).toHaveLength(stored.log.length)
      await setTrusted(orgs.brew, false)
      await setPublication(harness.tenantA.id, {})
    })

    it('does not trust the organisation on approval unless the tenant turns that on @S-194', async () => {
      expect(DEFAULT_PUBLICATION_SETTINGS.trustOnApproval).toBe(false)
      const stored = (await read('tenants', harness.tenantA.id)) as Doc
      expect(tenantPublicationSettings(stored as never).trustOnApproval).toBe(false)
      await setPublication(harness.tenantA.id, {})
      const listing = await job(orgs.brew)
      await checkout(users.owner, { jobId: listing.id })
      expect(await approve(admin, listing.id)).toMatchObject({ changed: true, organisationTrusted: false, status: 'published' })
      expect((await read('organisations', orgs.brew.id)).trusted).toBe(false)
    })

    it('lets an editor approve but never trust, even with trust-on-approval on @S-194', async () => {
      await setPublication(harness.tenantA.id, { trustOnApproval: true })
      const editor = await makeUser('editor', [{ role: 'editor', tenant: harness.tenantA.id }])
      const listing = await job(orgs.brew)
      await checkout(users.owner, { jobId: listing.id })
      expect(await approve(editor, listing.id)).toMatchObject({ changed: true, organisationTrusted: false })
      expect((await read('organisations', orgs.brew.id)).trusted).toBe(false)
      await setPublication(harness.tenantA.id, {})
    })

    it('refuses to approve a pending job that never went through checkout @S-195', async () => {
      // An employer may create a job as pending; nothing was bought, so Approve must not publish it.
      const skipped = await job(orgs.brew, { status: 'pending' })
      await expect(approve(admin, skipped.id)).rejects.toSatisfy(refusedApproval('not_checked_out'))
      const stored = await read('jobs', skipped.id)
      expect(stored.status).toBe('pending')
      expect(stored.publishedAt).toBeFalsy()

    })

    it('shows approvals and other moves in the organisation History @S-191', async () => {
      const listing = await job(orgs.brew)
      await checkout(users.owner, { jobId: listing.id })
      await approve(admin, listing.id)
      const history = await organisationHistory({ organisation: orgs.brew.id, payload })
      const events = history.entries.filter((entry) => entry.kind === 'job' && String(entry.job?.id) === String(listing.id))
      expect(events.map((entry) => entry.event)).toEqual(['posted', 'pending', 'published'])
      expect(events.at(-1)?.by).toMatchObject({ id: admin.id })
    })

    it('refuses everyone but the job’s own site managers, and never says which ids exist @S-195', async () => {
      const listing = await job(orgs.brew)
      await checkout(users.owner, { jobId: listing.id })

      // Another tenant's site manager, the employer, a seeker and a signed-out caller.
      await expect(approve(adminB, listing.id, harness.tenantB.id)).rejects.toSatisfy(refusedApproval('not_found'))
      await expect(approve(adminB, listing.id)).rejects.toSatisfy(refusedApproval('not_found'))
      await expect(approve(users.owner, listing.id)).rejects.toSatisfy(refusedApproval('not_found'))
      await expect(approve(users.seeker, listing.id)).rejects.toSatisfy(refusedApproval('not_found'))
      await expect(approve(null, listing.id)).rejects.toSatisfy(refusedApproval('not_found'))
      // A site manager through the wrong tenant's site.
      await expect(approve(admin, listing.id, harness.tenantB.id)).rejects.toSatisfy(refusedApproval('not_found'))
      await expect(approve(admin, 999_999)).rejects.toSatisfy(refusedApproval('not_found'))

      const stored = await read('jobs', listing.id)
      expect(stored.status).toBe('pending')
      expect((await read('organisations', orgs.brew.id)).trusted).toBe(false)
    })

    it('only approves a job that is waiting for approval @S-195', async () => {
      const draft = await job(orgs.brew)
      await expect(approve(admin, draft.id)).rejects.toSatisfy(refusedApproval('not_awaiting_approval'))

      const waiting = await job(orgs.brew)
      await checkout(users.member, { jobId: waiting.id })
      expect((await read('jobs', waiting.id)).status).toBe('waiting_for_purchase')
      await expect(approve(admin, waiting.id)).rejects.toSatisfy(refusedApproval('not_awaiting_approval'))
    })

    it('approves through the endpoint @S-194 @S-195', async () => {
      const listing = await job(orgs.brew)
      await checkout(users.owner, { jobId: listing.id })
      const endpoint = approveJobEndpoint({ slugs: DEFAULT_PAYLOAD_JOBS_SLUGS })
      const call = async (user: null | User, id: string) => {
        const req = await createPayloadRequest({ payload, req: { headers: new Headers(), routeParams: { id } } as never, user: user as never })
        const response = (await endpoint.handler(req)) as Response
        return { body: (await response.json()) as Record<string, any>, status: response.status }
      }
      expect(endpoint).toMatchObject({ method: 'post', path: '/:id/approve' })
      expect((await call(users.owner, String(listing.id))).status).toBe(404)
      expect((await call(adminB, String(listing.id))).status).toBe(404)
      expect(await call(admin, String(listing.id))).toMatchObject({ body: { changed: true, status: 'published' }, status: 200 })
      await setTrusted(orgs.brew, false)
    })

    it('rejects a pending job with a stored reason, back to a draft the employer can resubmit @S-116', async () => {
      await setPublication(harness.tenantA.id, { moderation: 'always' })
      await setTrusted(orgs.brew, false)
      const held = await job(orgs.brew)
      expect((await checkout(users.owner, { jobId: held.id })).job.status).toBe('pending')
      const reject = async (user: null | User, reason: unknown, tenantID: null | number = harness.tenantA.id) =>
        rejectJob({ jobId: held.id, payload, reason, req: await reqFor(user), slugs: DEFAULT_PAYLOAD_JOBS_SLUGS, tenantID, user })

      // A reason is required, and only this tenant's staff may reject.
      await expect(reject(admin, '   ')).rejects.toSatisfy(refusedApproval('reason_required'))
      await expect(reject(admin, undefined)).rejects.toSatisfy(refusedApproval('reason_required'))
      await expect(reject(users.owner, 'No')).rejects.toSatisfy(refusedApproval('not_found'))
      await expect(reject(adminB, 'No')).rejects.toSatisfy(refusedApproval('not_found'))
      expect((await read('jobs', held.id)).status).toBe('pending')

      expect(await reject(admin, '  Add the salary range  ')).toMatchObject({ changed: true, reason: 'Add the salary range', status: 'draft' })
      const stored = await read('jobs', held.id)
      expect(stored).toMatchObject({ rejectionReason: 'Add the salary range', status: 'draft' })
      expect(stored.rejectedAt).toBeTruthy()
      expect(stored.publishedAt ?? null).toBeNull()
      expect((await logOf(held.id)).at(-1)).toEqual(['pending', 'draft', 'staff'])

      // Not pending any more: a second rejection is refused.
      await expect(reject(admin, 'Again')).rejects.toSatisfy(refusedApproval('not_awaiting_approval'))

      // Submitting again clears the reason.
      expect((await checkout(users.owner, { jobId: held.id })).job.status).toBe('pending')
      expect(await read('jobs', held.id)).toMatchObject({ rejectionReason: null, rejectedAt: null })
      await setPublication(harness.tenantA.id, {})
    })

    it('serves reject over POST /:id/reject and tells the employer why @S-116', async () => {
      await setPublication(harness.tenantA.id, { moderation: 'always' })
      const held = await job(orgs.brew)
      await checkout(users.owner, { jobId: held.id })
      const endpoint = rejectJobEndpoint({ slugs: DEFAULT_PAYLOAD_JOBS_SLUGS })
      expect(endpoint).toMatchObject({ method: 'post', path: '/:id/reject' })
      const call = async (user: null | User, body: unknown) => {
        const req = await createPayloadRequest({
          payload,
          req: { headers: new Headers(), json: async () => body, routeParams: { id: String(held.id) } } as never,
          user: user as never,
        })
        const response = (await endpoint.handler(req)) as Response
        return { body: (await response.json()) as Record<string, any>, status: response.status }
      }
      expect((await call(users.owner, { reason: 'x' })).status).toBe(404)
      expect(await call(admin, {})).toMatchObject({ body: { error: { code: 'reason_required' } }, status: 400 })
      expect(await call(admin, { reason: 'Photos are not allowed' })).toMatchObject({ body: { changed: true, status: 'draft' }, status: 200 })

      expect(await read('jobs', held.id)).toMatchObject({ rejectionReason: 'Photos are not allowed', status: 'draft' })
      await setPublication(harness.tenantA.id, {})
    })
  })
})
