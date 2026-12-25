import { applyRedirect, type RedirectConfig } from '@labcat2020/payload-email-cloudflare'
import { loadTenantTransport, type TenantTransport } from '@mission-control/payload-jobs'
import { sendViaSmtp, type EmailMessageInput, type SmtpConfig } from '@mission-control/payload-email-smtp'
import type { PayloadEmailAdapter } from 'payload'

/**
 * mission-control: per-tenant email transport (PJ-131, S-115).
 *
 * Wraps the Cloudflare Email Sending adapter. For each message it finds the sending tenant:
 * by the `tenant` the email engine puts on the message, or, for mail without one, by the
 * `from` address when exactly one tenant owns it:
 *
 * - Cloudflare (the default, and any sender no tenant owns): the wrapped adapter sends it.
 * - SMTP: the message goes over the tenant's own SMTP server, with its password or Google
 *   OAuth2 credentials, decrypted only for this send.
 *
 * The non-production redirect (PJ-94) applies to SMTP too, so a preview never emails the public.
 * An SMTP tenant with missing or unreadable credentials fails with a short reason; it never
 * falls back to Cloudflare, and the reason never contains a credential, recipient or body.
 */

type SendSmtp = (config: SmtpConfig, message: EmailMessageInput) => Promise<string>

export type TenantEmailOptions = {
  /** The adapter used for Cloudflare tenants. */
  cloudflare: PayloadEmailAdapter
  /** Test seam: resolve the transport for a sender address. */
  load?: typeof loadTenantTransport
  redirect?: () => RedirectConfig | undefined
  /**
   * True in the e2e stack: mail goes to the local capture server through the Cloudflare adapter,
   * for SMTP tenants too, so a test can never open a real SMTP connection.
   */
  capture?: () => boolean
  /** Test seam: replaces the SMTP client, and lets tests run outside Workers. */
  send?: SendSmtp
}

const isWorkersRuntime = (): boolean =>
  typeof globalThis.navigator !== 'undefined' && globalThis.navigator?.userAgent === 'Cloudflare-Workers'

/** `jobs@example.com` from `jobs@example.com`, `Name <jobs@example.com>` or `{ address }`. */
export const senderAddress = (from: unknown): string => {
  const raw = typeof from === 'string' ? from : (from as { address?: string } | null | undefined)?.address ?? ''
  const angle = /<([^<>]+)>/.exec(raw)

  return (angle?.[1] ?? raw).trim()
}

export const toSmtpConfig = (
  transport: Extract<TenantTransport, { smtp: object }>,
  from: { address: string; name?: string },
): SmtpConfig => {
  const { smtp } = transport

  return {
    ...(smtp.auth === 'xoauth2' ? { auth: 'xoauth2' as const, oauth: smtp.oauth } : { auth: 'password' as const, password: smtp.password }),
    fromAddress: from.address,
    ...(from.name ? { fromName: from.name } : {}),
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    username: smtp.username,
  }
}

export const tenantEmail =
  (options: TenantEmailOptions): PayloadEmailAdapter =>
  (args) => {
    const cloudflare = options.cloudflare(args)
    const { payload } = args

    return {
      ...cloudflare,
      name: 'tenant-email',
      async sendEmail(raw) {
        const { tenant, ...rest } = raw as EmailMessageInput & { tenant?: number | string }
        const message = rest as EmailMessageInput
        const address = senderAddress(message.from)
        const transport = await (options.load ?? loadTenantTransport)(payload, { fromAddress: address, tenantID: tenant })
        if (transport.provider === 'cloudflare' || options.capture?.()) return cloudflare.sendEmail(message as never)

        if (!transport.smtp) throw new Error(transport.reason)

        let outgoing = message
        const redirect = options.redirect?.()
        if (redirect) {
          const inbox = redirect.to?.trim()
          if (!inbox) {
            return payload.logger.info({ msg: 'Email not sent (redirect is on but no redirect inbox is configured).' })
          }
          outgoing = applyRedirect(message, inbox, redirect.label?.trim() || 'non-production') as EmailMessageInput
        }
        // Outside Workers there are no TCP sockets: log and deliver nothing, as the other adapters do.
        if (!options.send && !isWorkersRuntime()) {
          return payload.logger.info({ msg: 'Email not sent (console transport: SMTP needs the Workers runtime).' })
        }
        const fromName = typeof message.from === 'object' ? message.from?.name : undefined
        const messageId = await (options.send ?? sendViaSmtp)(
          toSmtpConfig(transport as Extract<TenantTransport, { smtp: object }>, { address, ...(fromName ? { name: fromName } : {}) }),
          outgoing,
        )

        return { messageId }
      },
    }
  }
