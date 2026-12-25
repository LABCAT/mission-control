/**
 * `/health` for the CMS (PJ-41): 200 when the Worker can reach the database, 503 when it cannot.
 * `no-store`, because a cached 200 would keep UptimeRobot green through an outage. The sites'
 * own `/health` calls this one, and the 503 names the check that failed so an operator can tell
 * the database from the Worker.
 */
export type CmsHealthCheck = { ms: number; name: string; ok: boolean }

/** Run one named check; a check that throws is a failure, not an error page. */
const runCheck = async (name: string, check: () => Promise<unknown>): Promise<CmsHealthCheck> => {
  const started = Date.now()
  try {
    await check()
    return { ms: Date.now() - started, name, ok: true }
  } catch {
    return { ms: Date.now() - started, name, ok: false }
  }
}

export const healthResponse = async (checks: Record<string, () => Promise<unknown>>): Promise<Response> => {
  const results = await Promise.all(Object.entries(checks).map(([name, check]) => runCheck(name, check)))
  const failed = results.filter((result) => !result.ok)
  const ok = failed.length === 0

  return new Response(
    JSON.stringify({
      checks: results,
      ...(ok ? {} : { failed: failed.map((result) => result.name) }),
      status: ok ? 'ok' : 'degraded',
      time: new Date().toISOString(),
    }),
    {
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json; charset=utf-8',
        ...(ok ? {} : { 'x-health-detail': failed.map((result) => `check "${result.name}" failed`).join(', ') }),
      },
      status: ok ? 200 : 503,
    },
  )
}

/** Ask the database a question. A missing pool is a failure: a check that cannot run must not pass. */
const database = async (): Promise<void> => {
  const [{ getPayload }, { default: config }] = await Promise.all([
    import('payload'),
    import('./payload.config'),
  ])
  const payload = await getPayload({ config })
  const pool = payload.db.pool
  if (!pool) throw new Error('no database pool')
  await pool.query('select 1')
}

export const health = (): Promise<Response> => healthResponse({ database })
