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

/**
 * Spend an emailed verification token. Returns the user's id when this call used the token, or
 * null when it was already spent or never existed. The token works once.
 */
export const spendVerificationToken = async (
  payload: Payload,
  usersSlug: string,
  token: string,
): Promise<null | number | string> => {
  const sql = tableOf(payload, usersSlug)
  if (!sql) return null

  const { rows } = await sql.query(
    `UPDATE ${sql.table}
        SET _verified = true, _verificationtoken = NULL
      WHERE _verificationtoken = $1
    RETURNING id`,
    [token],
  )

  return (rows[0]?.id as number | string | undefined) ?? null
}
