/**
 * The orders side of the Xero payment sync (S-096): how payload-xero's read-only sync reaches the
 * job board's orders. It never talks to Xero itself.
 *
 * - Open orders are this tenant's `invoiced` orders that carry a Xero invoice reference.
 * - A paid invoice marks its order paid with Xero's paid date. The order's own hooks then release
 *   the job and send the one "order paid" email, so a second run, which no longer sees the order
 *   as open, sends nothing more.
 * - A voided or deleted invoice cancels the order; its job is not released.
 * - An invoice past its due date with something owing stamps `overdueSince` on the order, which
 *   the site manager's dashboard lists. Paying or cancelling the order clears it (the order rules
 *   do that), and the stamp is only written when the flag changes, so `overdueSince` keeps the
 *   first day it was noticed.
 */
import type { CollectionSlug, Payload } from 'payload'

import { ORDER_SYSTEM_CONTEXT, tenantIDOf } from '@mission-control/payload-jobs'
import type { InvoiceOrderStore, OpenInvoiceOrder, XeroSettingsDoc } from '@mission-control/payload-xero'

import { XERO_EXTERNAL_REF_PROVIDER } from './order-invoice'

type Rec = Record<string, unknown>

const isRecord = (value: unknown): value is Rec => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** The Xero InvoiceID recorded on an order's external references, if any. */
export const xeroInvoiceIdOf = (order: unknown): null | string => {
  const refs = isRecord(order) && Array.isArray(order.externalRefs) ? order.externalRefs : []
  for (const ref of refs) {
    if (isRecord(ref) && ref.provider === XERO_EXTERNAL_REF_PROVIDER && typeof ref.externalId === 'string' && ref.externalId) {
      return ref.externalId
    }
  }

  return null
}

export type OrderPaymentStoreOptions = {
  /** Test clock. */
  now?: () => Date
  /** The orders collection slug. Defaults to `orders`. */
  ordersSlug?: string
  payload: Payload
  settings: XeroSettingsDoc
}

export const orderPaymentStore = ({
  now = () => new Date(),
  ordersSlug = 'orders',
  payload,
  settings,
}: OrderPaymentStoreOptions): InvoiceOrderStore => {
  const tenantID = tenantIDOf(settings.tenant)
  // What the last listing saw, so the sync can tell whether the flag needs to change.
  const flagged = new Map<string, boolean>()

  const update = async (orderId: number | string, data: Rec): Promise<void> => {
    await payload.update({
      collection: ordersSlug as CollectionSlug,
      context: { [ORDER_SYSTEM_CONTEXT]: true },
      data: data as never,
      depth: 0,
      id: orderId,
      overrideAccess: true,
    })
  }

  return {
    listOpenOrders: async () => {
      flagged.clear()
      const { docs } = await payload.find({
        collection: ordersSlug as CollectionSlug,
        depth: 0,
        overrideAccess: true,
        pagination: false,
        where: {
          and: [{ status: { equals: 'invoiced' } }, ...(tenantID === null ? [] : [{ tenant: { equals: tenantID } }])],
        },
      })

      const open: OpenInvoiceOrder[] = []
      for (const order of docs as unknown as (Rec & { id: number | string })[]) {
        const invoiceId = xeroInvoiceIdOf(order)
        if (!invoiceId) continue

        flagged.set(String(order.id), Boolean(order.overdueSince))
        open.push({ invoiceId, orderId: order.id })
      }

      return open
    },
    markCancelled: async (order) => {
      await update(order.orderId, { status: 'cancelled' })
    },
    markPaid: async (order, details) => {
      await update(order.orderId, { status: 'paid', ...(details.paidAt ? { paidAt: details.paidAt.toISOString() } : {}) })
    },
    overdue: {
      isFlaggedOverdue: (order) => flagged.get(String(order.orderId)) === true,
      setOverdue: async (order, overdue) => {
        await update(order.orderId, { overdueSince: overdue ? now().toISOString() : null })
        flagged.set(String(order.orderId), overdue)
      },
    },
  }
}
