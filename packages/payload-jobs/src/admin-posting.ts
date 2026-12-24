import { Forbidden, type CollectionSlug, type Endpoint, type PayloadRequest } from 'payload'

import { hasTenantRole, isSeekerOnly, isSuperAdmin, type MissionControlUser } from './access'
import { tenantIDOf } from './catalog'
import { checkoutJob, CheckoutError, parseCheckoutInput, type CheckoutOptions } from './checkout'
import { ORDER_STAFF_ROLES } from './orders'
import { DEFAULT_PAYLOAD_JOBS_SLUGS, type PayloadJobsCollectionSlugs } from './slugs'

/**
 * A site manager posts a job for an organisation (S-046). The job is made in the admin, under
 * the organisation, and this is the step that bills it: the same checkout an employer goes
 * through (`checkoutJob`), run by staff. It prices the plan on the server, raises the order for the
 * organisation (so it shows in the organisation's history and dashboard), and the invoice-sync
 * adapters invoice it to the organisation's billing details exactly as for a job it posted itself.
 *
 * Nothing new is priced or invoiced here, so there is no second money path to keep in step.
 * Money is the site manager's alone (`ORDER_STAFF_ROLES`): an editor, who can make the job, gets
 * a 404 so ids can't be probed.
 */

const notFound = (): Response =>
  Response.json({ error: { code: 'not_found', message: 'Job not found' } }, { headers: { 'Cache-Control': 'private, no-store' }, status: 404 })

/** Whether `user` may raise orders for a job of `jobTenant`: super admins and the tenant's site managers. */
export const canRaiseOrderFor = (
  user: MissionControlUser | null | undefined,
  jobTenant: null | number | string,
  tenantScoped: boolean,
): boolean => {
  if (!user || isSeekerOnly(user)) return false
  if (isSuperAdmin(user)) return true
  if (!tenantScoped || jobTenant === null) return false

  return hasTenantRole(user, jobTenant, ORDER_STAFF_ROLES)
}

export type RaiseJobOrderOptions = CheckoutOptions & {
  slugs?: PayloadJobsCollectionSlugs
  tenantScoped?: boolean
}

/**
 * `POST /api/<jobs>/:id/invoice` with `{ "planId": 1, "addOnIds": [], "closeDate": "2027-01-31",
 * "couponCode": "" }`. The body carries ids and a date, never an amount. Repeating the same
 * request returns the same order (`created: false`); a different plan on a job that is already
 * ordered is refused (`already_checked_out`).
 */
export const raiseJobOrderEndpoint = ({
  slugs = DEFAULT_PAYLOAD_JOBS_SLUGS,
  tenantScoped = true,
  ...checkoutOptions
}: RaiseJobOrderOptions = {}): Endpoint => ({
  handler: async (req: PayloadRequest) => {
    const id = req.routeParams?.id
    if ((typeof id !== 'string' && typeof id !== 'number') || !String(id)) {
      return Response.json({ error: { code: 'invalid_request', message: 'Job id is required' } }, { status: 400 })
    }

    try {
      const user = (req.user as MissionControlUser | null | undefined) ?? null
      if (!user) return Response.json({ error: { code: 'not_authenticated', message: 'Not signed in.' } }, { status: 401 })

      const job = (await req.payload.findByID({
        collection: slugs.jobs as CollectionSlug,
        depth: 0,
        disableErrors: true,
        id,
        overrideAccess: true,
        req,
        select: { tenant: true } as never,
      })) as null | { tenant?: unknown }
      const jobTenant = tenantScoped ? tenantIDOf(job?.tenant) : null
      if (!job || !canRaiseOrderFor(user, jobTenant, tenantScoped)) return notFound()

      let body: unknown
      try {
        body = await req.json?.()
      } catch {
        throw new CheckoutError('invalid_request', 'The request body is not valid JSON')
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new CheckoutError('invalid_request', 'The request body must be an object')
      }
      const input = parseCheckoutInput({ ...(body as Record<string, unknown>), jobId: id })
      // Staff pay for the organisation's job with money, not the organisation's credits.
      input.useCredit = false

      const result = await checkoutJob({
        input,
        options: { ...checkoutOptions, slugs, tenantScoped },
        payload: req.payload,
        req,
        tenantID: jobTenant,
        user,
      })

      return Response.json(result, {
        headers: { 'Cache-Control': 'private, no-store' },
        status: result.created ? 201 : 200,
      })
    } catch (error) {
      if (error instanceof CheckoutError) {
        return Response.json(
          { error: { code: error.code, message: error.message, ...error.detail } },
          { headers: { 'Cache-Control': 'private, no-store' }, status: error.status },
        )
      }
      if (error instanceof Forbidden) {
        return Response.json(
          { error: { code: 'view_as_blocked', message: 'This is not available while viewing the site as a user.' } },
          { status: 403 },
        )
      }
      req.payload.logger.error({ err: error, msg: 'admin posting: invoice job failed' })

      return Response.json({ error: { code: 'server_error', message: 'Something went wrong.' } }, { status: 500 })
    }
  },
  method: 'post',
  path: '/:id/invoice',
})
