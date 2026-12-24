import { APIError, type CollectionSlug, type Field, type Payload, type PayloadRequest } from 'payload'

import { isSuperAdmin } from '../access'

/**
 * Per-tenant email transport (PJ-131, S-115).
 *
 * A tenant sends through Cloudflare Email Sending (the default) or through its own SMTP server,
 * with a password or with Google OAuth2 (XOAUTH2).
 *
 * Credentials are entered by a super admin in the admin panel and are write-only:
 *
 * - The inputs (`password`, `oauthClientId`, `oauthClientSecret`, `oauthRefreshToken`) are
 *   virtual fields. They are never stored and never read back.
 * - On save, the `beforeChange` hook merges them into one JSON blob and encrypts it with
 *   AES-256-GCM. The key is derived (HKDF-SHA-256) from `PAYLOAD_SECRET`, so this adds no
 *   secret or variable of its own. The tenant's ID is bound in as additional authenticated
 *   data, so a blob copied onto another tenant's row cannot be decrypted.
 * - The ciphertext lives in a hidden field that no API read can return. Only
 *   `loadTenantTransport` (a server-side call with `overrideAccess`) decrypts it, at send time.
 *
 * Rotating `PAYLOAD_SECRET` makes stored credentials unreadable; they must be entered again.
 * Nothing here logs, throws or returns plaintext or ciphertext.
 */

export type EmailProvider = 'cloudflare' | 'smtp'
export type SmtpSecure = 'starttls' | 'tls'
export type SmtpAuth = 'password' | 'xoauth2'

export const EMAIL_PROVIDERS: readonly EmailProvider[] = ['cloudflare', 'smtp']

/** The plaintext inside the encrypted blob. */
export type SmtpSecrets = {
  oauthClientId?: string
  oauthClientSecret?: string
  oauthRefreshToken?: string
  password?: string
}

const SECRET_INPUTS = ['password', 'oauthClientId', 'oauthClientSecret', 'oauthRefreshToken'] as const

const VERSION = 'v1'
const IV_BYTES = 12
const HKDF_INFO = 'mission-control tenant email credentials v1'

export class TransportCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TransportCryptoError'
  }
}

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new TransportCryptoError('Invalid encrypted credentials')
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')

  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))
}

const deriveKey = async (secret: string): Promise<CryptoKey> => {
  if (!secret) throw new TransportCryptoError('PAYLOAD_SECRET is not set')
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'])

  return crypto.subtle.deriveKey(
    { hash: 'SHA-256', info: new TextEncoder().encode(HKDF_INFO), name: 'HKDF', salt: new Uint8Array(32) },
    material,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Authenticated data for the cipher: one tenant, nothing else. */
export const credentialsContext = (tenantID: number | string): string => `tenant-email:${tenantID}`

export const encryptSecrets = async (
  secrets: SmtpSecrets,
  payloadSecret: string,
  tenantID: number | string,
): Promise<string> => {
  const key = await deriveKey(payloadSecret)
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const ciphertext = await crypto.subtle.encrypt(
    { additionalData: new TextEncoder().encode(credentialsContext(tenantID)), iv, name: 'AES-GCM' },
    key,
    new TextEncoder().encode(JSON.stringify(secrets)),
  )

  return `${VERSION}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`
}

export const decryptSecrets = async (
  blob: string,
  payloadSecret: string,
  tenantID: number | string,
): Promise<SmtpSecrets> => {
  const parts = blob.split('.')
  if (parts.length !== 3 || parts[0] !== VERSION) throw new TransportCryptoError('Invalid encrypted credentials')

  try {
    const key = await deriveKey(payloadSecret)
    const iv = fromBase64Url(parts[1] as string)
    if (iv.byteLength !== IV_BYTES) throw new TransportCryptoError('Invalid encrypted credentials')
    const plain = await crypto.subtle.decrypt(
      { additionalData: new TextEncoder().encode(credentialsContext(tenantID)), iv, name: 'AES-GCM' },
      key,
      fromBase64Url(parts[2] as string),
    )

    return JSON.parse(new TextDecoder().decode(plain)) as SmtpSecrets
  } catch {
    // Generic on purpose: wrong secret, tampering and a wrong tenant look the same.
    throw new TransportCryptoError('Could not decrypt credentials')
  }
}

type SmtpGroup = {
  auth?: null | SmtpAuth
  clearCredentials?: boolean | null
  credentialsSaved?: boolean | null
  encrypted?: null | string
  host?: null | string
  oauthClientId?: null | string
  oauthClientSecret?: null | string
  oauthRefreshToken?: null | string
  password?: null | string
  port?: null | number
  secure?: null | SmtpSecure
  username?: null | string
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const CONNECTION_FIELDS = ['host', 'port', 'secure', 'username', 'auth'] as const

const DEFAULT_SMTP = { auth: 'password', host: 'smtp.gmail.com', port: 465, secure: 'tls' } as const

/** Compare with the saved value, treating "never saved" as the field's default. */
const sameValue = (before: unknown, after: unknown, key: (typeof CONNECTION_FIELDS)[number]): boolean => {
  const saved = before ?? (key === 'username' ? '' : DEFAULT_SMTP[key])
  const next = typeof after === 'string' ? after.trim() : after

  return String(saved).trim().toLowerCase() === String(next ?? '').trim().toLowerCase()
}

/** Context flag: only the group's own hook may write the ciphertext field. */
const WRITE_FLAG = 'tenantEmailCredentialsWrite'

/**
 * Turn the write-only inputs into the encrypted blob. Blank inputs keep what is stored, so a
 * super admin can replace one value without re-entering the rest; "Remove saved credentials"
 * clears them all. Whatever a client sends for `encrypted` or `credentialsSaved` is ignored.
 */
export const applyCredentialInputs = async (args: {
  originalDoc?: Record<string, unknown> | null
  payloadSecret: string
  req: Pick<PayloadRequest, 'context'>
  tenantID?: null | number | string
  value: SmtpGroup | null | undefined
}): Promise<SmtpGroup | null | undefined> => {
  const { originalDoc, payloadSecret, req, tenantID, value } = args
  if (!value || typeof value !== 'object') return value

  const stored = (originalDoc?.emailTransport as { smtp?: SmtpGroup } | undefined)?.smtp?.encrypted ?? null
  const entered: SmtpSecrets = {}
  for (const key of SECRET_INPUTS) {
    const text = nonEmpty(value[key])
    if (text) entered[key] = text
  }
  const wantsClear = value.clearCredentials === true
  // Saved secrets belong to the server they were entered for. If where or who we connect as
  // changes, they are dropped unless re-entered, so they never go to a new host.
  const previous = (originalDoc?.emailTransport as { smtp?: SmtpGroup } | undefined)?.smtp
  const connectionChanged =
    Boolean(stored) &&
    CONNECTION_FIELDS.some((key) => value[key] !== undefined && !sameValue(previous?.[key], value[key], key))
  const next: SmtpGroup = { ...value }
  for (const key of SECRET_INPUTS) delete next[key]
  delete next.clearCredentials

  if (wantsClear || Object.keys(entered).length > 0) {
    if (tenantID === null || tenantID === undefined) {
      throw new APIError('Save the tenant first, then add its email credentials.', 400, undefined, true)
    }
    let merged: SmtpSecrets = {}
    if (!wantsClear && !connectionChanged && stored) {
      try {
        merged = await decryptSecrets(stored, payloadSecret, tenantID)
      } catch {
        merged = {} // Unreadable (rotated secret): start again from what was entered.
      }
    }
    merged = { ...merged, ...entered }
    const hasAny = Object.keys(merged).length > 0
    next.encrypted = hasAny ? await encryptSecrets(merged, payloadSecret, tenantID) : null
    next.credentialsSaved = hasAny
  } else if (connectionChanged) {
    next.encrypted = null
    next.credentialsSaved = false
  } else {
    // Nothing entered: keep exactly what is stored, whatever the client sent.
    next.encrypted = stored
    next.credentialsSaved = Boolean(stored)
  }
  req.context[WRITE_FLAG] = true

  return next
}

const isSmtp = (_: unknown, sibling: Record<string, unknown>): boolean => sibling?.provider === 'smtp'
const isPassword = (_: unknown, sibling: Record<string, unknown>): boolean =>
  isSmtp(_, sibling) && (sibling?.auth ?? 'password') === 'password'
const isOauth = (_: unknown, sibling: Record<string, unknown>): boolean =>
  isSmtp(_, sibling) && sibling?.auth === 'xoauth2'

/** Fields for the multi-tenant `tenants` collection only: the loader reads that collection, so the single-tenant settings global does not get them. */
export const tenantEmailTransportFields = (condition?: (data: Record<string, unknown>) => boolean): Field[] => {
  const writeOnly = (name: (typeof SECRET_INPUTS)[number], label: string, show: typeof isSmtp): Field => ({
    name,
    type: 'text',
    label,
    // Not stored: no column, never returned. Blank keeps the saved value.
    virtual: true,
    admin: {
      autoComplete: 'off',
      condition: show,
      description: 'Write-only. Leave blank to keep the saved value. It cannot be shown again.',
    },
  })

  return [
    {
      name: 'emailTransport',
      type: 'group',
      admin: {
        ...(condition ? { condition } : {}),
        description:
          'How this site sends email. Cloudflare Email Sending is the default. Choose SMTP to send through the tenant’s own mail server (for Google Workspace use OAuth2).',
      },
      fields: [
        {
          name: 'provider',
          type: 'select',
          defaultValue: 'cloudflare',
          options: [
            { label: 'Cloudflare Email Sending', value: 'cloudflare' },
            { label: 'SMTP', value: 'smtp' },
          ],
          required: true,
        },
        {
          name: 'smtp',
          type: 'group',
          admin: { condition: isSmtp },
          // Connection details and the saved-credentials marker: super admins only (PJ-131).
          access: {
            create: ({ req }) => isSuperAdmin(req.user as never),
            read: ({ req }) => isSuperAdmin(req.user as never),
            update: ({ req }) => isSuperAdmin(req.user as never),
          },
          hooks: {
            // The write permission lasts for this one save only.
            afterChange: [
              ({ req, value }) => {
                req.context[WRITE_FLAG] = false

                return value
              },
            ],
            beforeChange: [
              ({ originalDoc, req, value }) =>
                applyCredentialInputs({
                  originalDoc: originalDoc as Record<string, unknown> | undefined,
                  payloadSecret: req.payload.secret,
                  req,
                  tenantID: (originalDoc as { id?: number | string } | undefined)?.id,
                  value: value as SmtpGroup,
                }),
            ],
          },
          fields: [
            { name: 'host', type: 'text', defaultValue: 'smtp.gmail.com' },
            { name: 'port', type: 'number', defaultValue: 465, min: 1, max: 65535, admin: { step: 1 } },
            {
              name: 'secure',
              type: 'select',
              defaultValue: 'tls',
              // A password must never cross the network before TLS is certain. Implicit TLS is
              // certain; STARTTLS is not (a server that does not offer it leaves the login in
              // the clear), so password logins use TLS. Google OAuth2 refuses without STARTTLS.
              validate: (value: null | string | undefined, { siblingData }: { siblingData: Record<string, unknown> }) =>
                (siblingData?.auth ?? 'password') === 'password' && value !== 'tls'
                  ? 'A password login needs implicit TLS (port 465). Use Google OAuth2 for STARTTLS (587).'
                  : true,
              options: [
                { label: 'STARTTLS (port 587)', value: 'starttls' },
                { label: 'TLS (port 465)', value: 'tls' },
              ],
            },
            {
              name: 'auth',
              type: 'select',
              defaultValue: 'password',
              options: [
                { label: 'Password', value: 'password' },
                { label: 'Google OAuth2', value: 'xoauth2' },
              ],
            },
            {
              name: 'username',
              type: 'text',
              admin: { description: 'The sending account, for example the Google Workspace user.' },
            },
            writeOnly('password', 'Password', isPassword),
            writeOnly('oauthClientId', 'OAuth client ID', isOauth),
            writeOnly('oauthClientSecret', 'OAuth client secret', isOauth),
            writeOnly('oauthRefreshToken', 'OAuth refresh token', isOauth),
            {
              name: 'clearCredentials',
              type: 'checkbox',
              virtual: true,
              label: 'Remove saved credentials',
              admin: { condition: isSmtp },
            },
            {
              name: 'credentialsSaved',
              type: 'checkbox',
              defaultValue: false,
              admin: { condition: isSmtp, description: 'Whether credentials are saved. The values are never shown.', readOnly: true },
            },
            {
              name: 'encrypted',
              type: 'text',
              // Never returned by the API or the admin panel. Only the group hook above may write it.
              access: {
                create: ({ req }) => req.context?.[WRITE_FLAG] === true,
                read: () => false,
                update: ({ req }) => req.context?.[WRITE_FLAG] === true,
              },
              admin: { hidden: true },
            },
          ],
        },
      ],
    },
  ]
}

export type TenantTransport =
  | { provider: 'cloudflare' }
  | { provider: 'smtp'; reason: string; smtp?: undefined }
  | {
      provider: 'smtp'
      reason?: undefined
      smtp: {
        auth: SmtpAuth
        host: string
        oauth?: { clientId: string; clientSecret: string; refreshToken: string }
        password?: string
        port: number
        secure: SmtpSecure
        username: string
      }
    }

type TransportTenant = {
  emailTransport?: { provider?: EmailProvider | null; smtp?: SmtpGroup | null } | null
  id: number | string
}

/** Resolve one tenant document into what a send needs. Never throws, never logs. */
export const resolveTenantTransport = async (tenant: TransportTenant, payloadSecret: string): Promise<TenantTransport> => {
  const transport = tenant.emailTransport
  if (transport?.provider !== 'smtp') return { provider: 'cloudflare' }

  const smtp = transport.smtp ?? {}
  const host = nonEmpty(smtp.host)
  const username = nonEmpty(smtp.username)
  if (!host || !username) return { provider: 'smtp', reason: 'SMTP host and username are not set' }
  if (!smtp.encrypted) return { provider: 'smtp', reason: 'SMTP credentials are not set' }

  let secrets: SmtpSecrets
  try {
    secrets = await decryptSecrets(smtp.encrypted, payloadSecret, tenant.id)
  } catch {
    return { provider: 'smtp', reason: 'SMTP credentials cannot be read; enter them again' }
  }

  const auth: SmtpAuth = smtp.auth === 'xoauth2' ? 'xoauth2' : 'password'
  const base = {
    auth,
    host,
    port: typeof smtp.port === 'number' ? smtp.port : 465,
    secure: smtp.secure === 'starttls' ? ('starttls' as const) : ('tls' as const),
    username,
  }
  if (auth === 'xoauth2') {
    const { oauthClientId, oauthClientSecret, oauthRefreshToken } = secrets
    if (!oauthClientId || !oauthClientSecret || !oauthRefreshToken) {
      return { provider: 'smtp', reason: 'SMTP OAuth2 credentials are incomplete' }
    }

    return {
      provider: 'smtp',
      smtp: { ...base, oauth: { clientId: oauthClientId, clientSecret: oauthClientSecret, refreshToken: oauthRefreshToken } },
    }
  }
  if (base.secure !== 'tls') return { provider: 'smtp', reason: 'SMTP password login needs implicit TLS (port 465)' }
  if (!secrets.password) return { provider: 'smtp', reason: 'SMTP password is not set' }

  return { provider: 'smtp', smtp: { ...base, password: secrets.password } }
}

export type TenantTransportLookup = {
  /**
   * The tenant that is sending. Always preferred: it cannot be confused with another tenant.
   * Without it, the sender address is used, and only when exactly one tenant owns it.
   */
  tenantID?: null | number | string
  /** The sender address the message uses (`jobs@example.com`). */
  fromAddress?: string
  tenantsSlug?: string
}

/**
 * The transport for one sending tenant. No tenant means Cloudflare. A tenant is found by its
 * ID when the message carries one; otherwise by sender address, but only when that address
 * belongs to exactly one tenant. An address shared by several tenants is never guessed: it
 * uses Cloudflare, so one tenant's SMTP choice cannot take over another tenant's mail.
 */
export const loadTenantTransport = async (
  payload: Pick<Payload, 'find' | 'findByID' | 'secret'>,
  { fromAddress, tenantID, tenantsSlug = 'tenants' }: TenantTransportLookup,
): Promise<TenantTransport> => {
  if (tenantID !== undefined && tenantID !== null && tenantID !== '') {
    const tenant = (await payload
      .findByID({ collection: tenantsSlug as CollectionSlug, depth: 0, id: tenantID, overrideAccess: true })
      .catch(() => null)) as unknown as null | TransportTenant
    if (!tenant) return { provider: 'cloudflare' }

    return resolveTenantTransport(tenant, payload.secret)
  }

  const address = (fromAddress ?? '').trim()
  if (!address) return { provider: 'cloudflare' }

  const found = await payload.find({
    collection: tenantsSlug as CollectionSlug,
    depth: 0,
    limit: 5,
    overrideAccess: true,
    pagination: false,
    where: { or: [{ emailFromAddress: { equals: address } }, { emailFromAddress: { equals: address.toLowerCase() } }] },
  })
  const tenants = found.docs as unknown as (TransportTenant & { emailFromAddress?: null | string })[]
  const matching = tenants.filter((tenant) => tenant.emailFromAddress?.trim().toLowerCase() === address.toLowerCase())
  if (matching.length !== 1) return { provider: 'cloudflare' }

  return resolveTenantTransport(matching[0] as TransportTenant, payload.secret)
}
