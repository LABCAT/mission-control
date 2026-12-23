import { Forbidden, type CollectionSlug, type Endpoint, type PayloadRequest } from 'payload'

import {
  AccountAuthError,
  accountResponse,
  enforceRateLimit,
  ERRORS,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  readBody,
  resolveAccountTenant,
  resolveAccountUser,
  type AccountAuthOptions,
  type AccountTenant,
  type RawUser,
} from './account-auth'
import { dropSession, sessionIDOf } from './account-sessions'
import { hasTenantRole } from './access'
import { assertNotViewingAs } from './view-as'

/**
 * What a signed-in job seeker manages for themselves on /account (PJ-83): their profile and their
 * sign-in options. Every endpoint answers for the signed-in seeker only: the user is the one the
 * session belongs to (re-read from the database), the tenant is the site key's, and nothing in a
 * request can name another user. Writes are refused during a view-as session, like the employer
 * job actions are.
 *
 * - `GET  /api/tenants/:slug/account/profile`          email and name
 * - `POST /api/tenants/:slug/account/profile`          `{ firstName, lastName }`
 * - `POST /api/tenants/:slug/account/password`         `{ currentPassword, newPassword }`; ends the other sessions
 * - `POST /api/tenants/:slug/account/sign-out-others`  ends every session but this one
 *
 * The email address is not editable here: changing it would need a verification round trip.
 */

export const NAME_MAX_LENGTH = 100

const NOT_SEEKER = { code: 'forbidden', message: 'Only job seekers can use this.', status: 403 } as const
const NOT_SIGNED_IN = { code: 'not_authenticated', message: 'Not signed in.', status: 401 } as const
const WRONG_PASSWORD = {
  code: 'wrong_password',
  message: 'The current password is not correct.',
  status: 400,
} as const
const BAD_PASSWORD = {
  code: 'invalid_password',
  message: `Choose a new password of ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`,
  status: 400,
} as const
const BAD_NAME = {
  code: 'invalid_name',
  message: `A name can be up to ${NAME_MAX_LENGTH} characters.`,
  status: 400,
} as const

export type SeekerAccountOptions = Pick<AccountAuthOptions, 'rateLimiter' | 'tenantsSlug' | 'usersSlug'>

const profileOf = (user: RawUser) => ({
  email: user.email,
  firstName: user.firstName ?? null,
  lastName: user.lastName ?? null,
})

/** A name field: text up to the limit, trimmed. Empty clears it. Anything else is refused. */
const nameField = (value: unknown): null | string => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new AccountAuthError(BAD_NAME)
  const trimmed = value.trim()
  if (trimmed.length > NAME_MAX_LENGTH) throw new AccountAuthError(BAD_NAME)

  return trimmed === '' ? null : trimmed
}

export const seekerAccountEndpoints = (incoming: SeekerAccountOptions = {}): Endpoint[] => {
  const tenantsSlug = incoming.tenantsSlug ?? 'tenants'
  const usersSlug = incoming.usersSlug ?? 'users'

  const endpoint = (
    method: Endpoint['method'],
    path: string,
    write: boolean,
    run: (args: {
      body: Record<string, unknown>
      req: PayloadRequest
      tenant: AccountTenant
      user: RawUser
    }) => Promise<unknown>,
  ): Endpoint => ({
    handler: async (req) => {
      try {
        const tenant = await resolveAccountTenant(req, { tenantsSlug })
        const user = await resolveAccountUser(req, tenant, { usersSlug })
        if (!user) throw new AccountAuthError(NOT_SIGNED_IN)
        if (!hasTenantRole(user, tenant.id, ['seeker'])) throw new AccountAuthError(NOT_SEEKER)
        // Before anything is read from the body or changed.
        if (write) await assertNotViewingAs(req, `account.${path}`)

        return accountResponse(await run({ body: write ? await readBody(req) : {}, req, tenant, user }))
      } catch (error) {
        if (error instanceof AccountAuthError) {
          return accountResponse({ error: { code: error.code, message: error.message } }, error.status, error.headers)
        }
        // assertNotViewingAs throws Payload's Forbidden.
        if (error instanceof Forbidden) {
          return accountResponse(
            { error: { code: ERRORS.viewAsBlocked.code, message: ERRORS.viewAsBlocked.message } },
            ERRORS.viewAsBlocked.status,
          )
        }
        req.payload.logger.error({ err: error, msg: `account: ${path} failed` })

        return accountResponse({ error: { code: 'server_error', message: 'Something went wrong.' } }, 500)
      }
    },
    method,
    path: `/:slug/account/${path}`,
  })

  const sessionsOf = async (req: PayloadRequest, id: number | string) =>
    (
      (await req.payload.db.findOne({
        collection: usersSlug as CollectionSlug,
        where: { id: { equals: id } },
      })) as null | { sessions?: { id: string }[] }
    )?.sessions ?? []

  /** Keep only the session that made this request, so every other device is signed out. */
  const endOtherSessions = async (req: PayloadRequest, user: RawUser): Promise<void> => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]
    const current = bearer ? sessionIDOf(bearer) : null
    for (const { id } of await sessionsOf(req, user.id)) {
      if (id !== current) await dropSession({ payload: req.payload, sid: id, userID: user.id, usersSlug })
    }
  }

  return [
    endpoint('get', 'profile', false, async ({ user }) => ({ profile: profileOf(user) })),
    endpoint('post', 'profile', true, async ({ body, req, user }) => {
      const data = { firstName: nameField(body.firstName), lastName: nameField(body.lastName) }
      const updated = (await req.payload.update({
        collection: usersSlug as CollectionSlug,
        data: data as never,
        depth: 0,
        id: user.id,
        overrideAccess: true,
        req,
      })) as unknown as RawUser

      return { ok: true, profile: profileOf(updated) }
    }),
    endpoint('post', 'password', true, async ({ body, req, tenant, user }) => {
      const { currentPassword, newPassword } = body
      if (
        typeof newPassword !== 'string' ||
        newPassword.length < PASSWORD_MIN_LENGTH ||
        newPassword.length > PASSWORD_MAX_LENGTH
      ) {
        throw new AccountAuthError(BAD_PASSWORD)
      }
      if (typeof currentPassword !== 'string' || currentPassword === '' || currentPassword.length > 1000) {
        throw new AccountAuthError(WRONG_PASSWORD)
      }

      // Guessing the current password is guessing a login, so it has the login's limit.
      await enforceRateLimit({
        action: 'change-password',
        identifier: user.email,
        options: { rateLimiter: incoming.rateLimiter },
        req,
        tenant,
      })

      let login
      try {
        login = await req.payload.login({
          collection: usersSlug as CollectionSlug,
          data: { email: user.email, password: currentPassword },
          overrideAccess: true,
        })
      } catch {
        throw new AccountAuthError(WRONG_PASSWORD)
      }
      // The check made a session of its own: it is not wanted.
      const checkSid = login.token ? sessionIDOf(login.token) : null
      if (checkSid) await dropSession({ payload: req.payload, sid: checkSid, userID: user.id, usersSlug })

      await req.payload.update({
        collection: usersSlug as CollectionSlug,
        data: { password: newPassword } as never,
        depth: 0,
        id: user.id,
        overrideAccess: true,
        req,
      })
      // Whoever knew the old password may still hold a session: end all but this one.
      await endOtherSessions(req, user)

      return { ok: true }
    }),
    endpoint('post', 'sign-out-others', true, async ({ req, user }) => {
      await endOtherSessions(req, user)

      return { ok: true }
    }),
  ]
}
