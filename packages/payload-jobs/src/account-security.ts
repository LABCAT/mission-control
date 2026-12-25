import type { CollectionConfig, CollectionSlug, Endpoint, Field, PayloadRequest } from 'payload'

import { getTenantRole, isSuperAdmin, type MissionControlUser } from './access'
import { isViewingAs } from './view-as'
import {
  AccountAuthError,
  accountResponse,
  enforceRateLimit,
  normaliseEmail,
  resolveOptions,
  type AccountAuthOptions,
  type RawUser,
  type ResolvedOptions,
} from './account-auth'

/**
 * Account security on the users collection (PJ-149, PJ-150).
 *
 * 1. `verificationSentAt` records when the emailed verification link was issued, so it can expire
 *    after seven days (see `account-verified.ts`). It is never in an API response.
 * 2. Payload mounts its own auth routes on the users collection (`/api/users/login`,
 *    `forgot-password`, `reset-password`, `verify/:token`). They answer without a site key, without
 *    Turnstile and without the account rate limiter, so a seeker or employer could use them to get
 *    round everything the site endpoints enforce (the password chosen at verification, the
 *    verification expiry, rate limits). Collection endpoints are matched before Payload's own, so
 *    the guards below sit in front of them:
 *      - every call is rate limited with the same limiter as the site endpoints;
 *      - for an account whose memberships are all site roles (seeker, employer) the route answers
 *        as if the credentials or token were wrong, or as if the email had been sent. Those
 *        people use the site endpoints;
 *      - everyone else (the admin's users) passes straight through to Payload, so admin login,
 *        password reset and the admin's own verify links keep working.
 */

export const accountUserFields: Field[] = [
  {
    name: 'verificationSentAt',
    type: 'date',
    access: { create: () => false, read: () => false, update: () => false },
    admin: { hidden: true, readOnly: true },
    hidden: true,
  },
]

/** True when every tenant membership is a site role: the person has no business in the admin. */
export const isSiteAccountOnly = (
  user: null | undefined | Pick<MissionControlUser, 'role' | 'tenants'>,
  accountRoles: ResolvedOptions['accountRoles'],
): boolean => {
  if (!user || isSuperAdmin(user as MissionControlUser)) return false

  const memberships = user.tenants ?? []

  return (
    memberships.length > 0 &&
    memberships.every((membership) => {
      const role = getTenantRole(user as MissionControlUser, tenantOf(membership))

      return role !== null && accountRoles.includes(role)
    })
  )
}

const tenantOf = (membership: unknown): number | string => {
  const tenant = (membership as { tenant?: unknown } | null)?.tenant

  return typeof tenant === 'object' && tenant !== null
    ? ((tenant as { id: number | string }).id)
    : (tenant as number | string)
}

type NativeRoute = {
  /** Which query to find the person the route is about. */
  find: 'email' | 'resetToken' | 'verifyToken'
  /** What a refused account is told, so a refusal looks like the route's ordinary failure. */
  refuse: () => Response
  method: Endpoint['method']
  path: string
}

const nativeResponse = (body: unknown, status: number): Response =>
  Response.json(body, { headers: { 'cache-control': 'no-store' }, status })

const ROUTES: Record<string, NativeRoute> = {
  'forgot-password': {
    find: 'email',
    method: 'post',
    path: '/forgot-password',
    // Payload always answers success, whether or not an email went out.
    refuse: () => nativeResponse({ message: 'Success' }, 200),
  },
  login: {
    find: 'email',
    method: 'post',
    path: '/login',
    refuse: () =>
      nativeResponse({ errors: [{ message: 'The email or password provided is incorrect.' }] }, 401),
  },
  'reset-password': {
    find: 'resetToken',
    method: 'post',
    path: '/reset-password',
    refuse: () =>
      nativeResponse({ errors: [{ message: 'Token is either invalid or has expired.' }] }, 403),
  },
  verify: {
    find: 'verifyToken',
    method: 'post',
    path: '/verify/:id',
    refuse: () => nativeResponse({ errors: [{ message: 'Verification token is invalid.' }] }, 403),
  },
}

const readJSON = async (req: PayloadRequest): Promise<Record<string, unknown>> => {
  try {
    // A copy: Payload's own handler reads the body again.
    const body: unknown = await (req as unknown as Request).clone().json()

    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const lookup = async (
  req: PayloadRequest,
  options: ResolvedOptions,
  route: NativeRoute,
  body: Record<string, unknown>,
): Promise<{ email: null | string; user: null | RawUser }> => {
  const collection = options.usersSlug as CollectionSlug
  const where = (() => {
    if (route.find === 'email') {
      const email = normaliseEmail(body.email)

      return email ? { email: { equals: email } } : null
    }

    const token = route.find === 'verifyToken' ? req.routeParams?.id : body.token

    return typeof token === 'string' && token && token.length <= 200
      ? { [route.find === 'verifyToken' ? '_verificationToken' : 'resetPasswordToken']: { equals: token } }
      : null
  })()

  const email = route.find === 'email' ? normaliseEmail(body.email) : null
  if (!where) return { email, user: null }

  const user = (await req.payload.db.findOne({ collection, where })) as unknown as null | RawUser

  return { email, user }
}

/** A token is secret: the limiter sees only a hash of it. */
const hashOf = async (value: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')

/** What the per-address (or per-token) limit counts for this call. */
const identifierOf = async (
  route: NativeRoute,
  req: PayloadRequest,
  body: Record<string, unknown>,
): Promise<null | string> => {
  if (route.find === 'email') return normaliseEmail(body.email)

  const token = route.find === 'verifyToken' ? req.routeParams?.id : body.token

  return typeof token === 'string' && token ? hashOf(token.slice(0, 200)) : null
}

const nativeEndpoint = (name: string, options: ResolvedOptions): Endpoint => {
  const route = ROUTES[name]!

  const endpoint: Endpoint = {
    handler: async (req) => {
      const body = route.method === 'post' ? await readJSON(req) : {}

      try {
        await enforceRateLimit({
          action: `native-${name}`,
          identifier: await identifierOf(route, req, body),
          options,
          req,
          tenant: { id: 'native' },
          // No site key here, so a caller could rotate x-end-user-ip to dodge the limit.
          trustEndUserIP: false,
        })
      } catch (error) {
        if (error instanceof AccountAuthError) {
          return accountResponse({ errors: [{ message: error.message }] }, error.status, error.headers)
        }

        throw error
      }

      const { user } = await lookup(req, options, route, body)

      // A view-as session (PJ-119) goes on to Payload, whose own hook refuses it with a 403.
      if (user && !isViewingAs(req) && isSiteAccountOnly(user, options.accountRoles)) return route.refuse()

      // Payload's own route: the next endpoint with this method and path.
      const slug = options.usersSlug as CollectionSlug
      const next = req.payload.collections[slug]?.config.endpoints
      const own = Array.isArray(next)
        ? next.find((candidate) => candidate.method === route.method && candidate.path === route.path && candidate.handler !== endpoint.handler)
        : undefined

      if (!own) return nativeResponse({ message: `Cannot ${route.method.toUpperCase()} ${route.path}` }, 404)

      return own.handler(req)
    },
    method: route.method,
    path: route.path,
  }

  return endpoint
}

/** Guards for Payload's own auth routes on the users collection (PJ-150). */
export const nativeAuthGuards = (incoming: AccountAuthOptions = {}): Endpoint[] => {
  const options = resolveOptions(incoming)

  return Object.keys(ROUTES).map((name) => nativeEndpoint(name, options))
}

/** Add the verification timestamp and the native route guards to the users collection. */
export const withAccountSecurity = (
  collection: CollectionConfig,
  accountAuth: AccountAuthOptions,
): CollectionConfig => ({
  ...collection,
  endpoints:
    collection.endpoints === false
      ? false
      : [...nativeAuthGuards(accountAuth), ...(collection.endpoints ?? [])],
  fields: [...collection.fields, ...accountUserFields],
})
