import type { CollectionSlug, Payload } from 'payload'

/**
 * Confirming an address, once (PJ-126). The welcome email goes out only for the caller whose
 * statement flipped `_verified` from false to true, so two requests that arrive together (a
 * verify link and a sign-in code, say) cannot both send it.
 *
 * It is one SQL statement on the Postgres pool, so the database decides the winner. Without the
 * pool (another adapter) it falls back to a plain update that cannot say who won; those hosts get
 * the correct result one request at a time.
 */

type Query = (text: string, values: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>

const identifier = (value: string): string => `"${value.replace(/"/g, '""')}"`

const tableOf = (payload: Payload, usersSlug: string): null | { query: Query; table: string } => {
  const db = payload.db as unknown as {
    pool?: { query?: Query }
    schemaName?: string
    tableNameMap?: Map<string, string>
  }
  const query = db.pool?.query?.bind(db.pool)
  if (!query) return null

  return {
    query,
    table: `${db.schemaName ? `${identifier(db.schemaName)}.` : ''}${identifier(
      db.tableNameMap?.get(usersSlug) ?? usersSlug.replace(/-/g, '_'),
    )}`,
  }
}

/**
 * Mark a user verified and clear their token. Returns true only when this call changed it from
 * unverified, which is when to send the welcome email.
 */
export const confirmUserAddress = async (
  payload: Payload,
  usersSlug: string,
  userID: number | string,
): Promise<boolean> => {
  const sql = tableOf(payload, usersSlug)

  if (!sql) {
    await payload.db.updateOne({
      id: userID,
      collection: usersSlug as CollectionSlug,
      data: { _verificationToken: null, _verified: true, updatedAt: null },
      returning: false,
    })

    return true
  }

  const { rows } = await sql.query(
    `UPDATE ${sql.table}
        SET _verified = true, _verificationtoken = NULL
      WHERE id = $1 AND _verified IS NOT TRUE
    RETURNING id`,
    [userID],
  )

  return rows.length > 0
}

/** How long an emailed verification link works (PJ-149). */
export const VERIFICATION_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** Issuing a new link inside this window sends nothing, so "resend" cannot be used to flood an inbox. */
export const VERIFICATION_RESEND_INTERVAL_MS = 60 * 1000

/** When the user's current verification link was issued, or null when it has no recorded time. */
export const verificationIssuedAt = (user: { verificationSentAt?: unknown }): null | number => {
  const value = user.verificationSentAt
  if (typeof value !== 'string' && !(value instanceof Date)) return null

  const time = new Date(value).getTime()

  return Number.isNaN(time) ? null : time
}

/**
 * True when the link was issued more than seven days ago. A token with no recorded time (made
 * before PJ-149) counts as expired: the person asks for a new one.
 */
export const isVerificationTokenExpired = (
  user: { verificationSentAt?: unknown },
  now: number = Date.now(),
): boolean => {
  const issued = verificationIssuedAt(user)

  return issued === null || now - issued > VERIFICATION_TOKEN_TTL_MS
}

/**
 * Spend an emailed verification token. Returns the user's id when this call used the token, or
 * null when it was already spent, expired or never existed. The token works once, and only inside
 * its seven days: the expiry is in the same statement, so a link cannot be spent at the edge.
 */
export const spendVerificationToken = async (
  payload: Payload,
  usersSlug: string,
  token: string,
  now: number = Date.now(),
): Promise<null | number | string> => {
  const sql = tableOf(payload, usersSlug)
  if (!sql) return null

  const { rows } = await sql.query(
    `UPDATE ${sql.table}
        SET _verified = true, _verificationtoken = NULL
      WHERE _verificationtoken = $1
        AND verification_sent_at > $2
    RETURNING id`,
    [token, new Date(now - VERIFICATION_TOKEN_TTL_MS).toISOString()],
  )

  return (rows[0]?.id as number | string | undefined) ?? null
}
