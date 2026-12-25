import { isSuperAdmin, safeReason, wrapInTenantLayout } from '@mission-control/payload-jobs'
import type { Endpoint } from 'payload'

/**
 * mission-control: "send a test" for a tenant's email transport (PJ-131, S-115).
 *
 * `POST /api/tenants/:id/test-email`, super admins only. It sends one short message from the
 * tenant's sender to the signed-in super admin's own address, through the same path as every
 * other email, so it uses the transport the tenant chose and the non-production redirect.
 * The answer says which transport the sender resolved to and whether it worked; a failure
 * reason is shortened and has addresses masked. No credential is ever included.
 */
export const sendTestEmailEndpoint: Endpoint = {
  path: '/:id/test-email',
  method: 'post',
  handler: async (req) => {
    if (!isSuperAdmin(req.user as never)) return Response.json({ error: 'Forbidden' }, { status: 403 })
    const id = (req.routeParams as { id?: string } | undefined)?.id
    const to = (req.user as { email?: string } | null)?.email
    if (!id || !to) return Response.json({ error: 'Not found' }, { status: 404 })

    const tenant = (await req.payload
      .findByID({ collection: 'tenants', depth: 0, id, overrideAccess: true })
      .catch(() => null)) as null | { id?: number | string; emailFromAddress?: null | string; emailFromName?: null | string; emailTransport?: { provider?: string }; name?: string }
    if (!tenant) return Response.json({ error: 'Not found' }, { status: 404 })
    if (!tenant.emailFromAddress) return Response.json({ error: 'The tenant has no sender address' }, { status: 400 })

    const transport = tenant.emailTransport?.provider === 'smtp' ? 'smtp' : 'cloudflare'
    try {
      // PJ-142: the test shows the tenant's layout too, so a site manager sees logo, colours and footer.
      const sentence = `This is a test of the ${transport === 'smtp' ? 'SMTP' : 'Cloudflare Email Sending'} transport.`
      const layout = await wrapInTenantLayout(req.payload, tenant.id ?? id, `<p>${sentence}</p>`)
      await req.payload.sendEmail({
        from: { address: tenant.emailFromAddress, ...(tenant.emailFromName ? { name: tenant.emailFromName } : {}) },
        tenant: tenant.id ?? id,
        subject: `Test email from ${tenant.name ?? 'your site'}`,
        html: layout.html,
        text: layout.text,
        to,
      })
    } catch (error) {
      return Response.json({ ok: false, transport, error: safeReason(error) }, { status: 502 })
    }

    return Response.json({ ok: true, transport })
  },
}
