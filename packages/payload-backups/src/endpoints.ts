import type { CollectionSlug, Endpoint, Payload, PayloadRequest } from 'payload'

import { BACKUP_REQUIRED_VARS, resolveBackupConfig } from './config'
import { openDestination, purgeBackups, RUN_ID_PATTERN, runPrefix, stepBackup } from './runner'
import type { BackupRuntime } from './types'

const NO_STORE = { 'Cache-Control': 'no-store' }
const json = (body: unknown, status = 200) => Response.json(body, { headers: NO_STORE, status })

/** The run row as the status page sees it: no resume cursor, no errors beyond the short message. */
const publicRun = (row: Record<string, any>) => ({
  dbBytes: row.dbBytes ?? 0,
  dbDocs: row.dbDocs ?? 0,
  error: row.error ?? null,
  filesBytes: row.filesBytes ?? 0,
  filesChecked: row.filesChecked ?? 0,
  filesCopied: row.filesCopied ?? 0,
  filesFailed: row.filesFailed ?? 0,
  finishedAt: row.finishedAt ?? null,
  phase: row.phase ?? null,
  purged: Boolean(row.purgedAt),
  runId: row.runId,
  startedAt: row.startedAt,
  status: row.status,
  trigger: row.trigger,
})

export const backupEndpoints = (
  rt: BackupRuntime,
  { env, isAllowed, manualBudgetMs }: { env: () => Record<string, string | undefined>; isAllowed: (user: unknown) => boolean; manualBudgetMs: number },
): Endpoint[] => {
  const guard = (handler: (req: PayloadRequest) => Promise<Response>) => async (req: PayloadRequest) => {
    if (!req.user) return json({ error: 'You must be signed in.' }, 401)
    if (!isAllowed(req.user)) return json({ error: 'Super admin access is required.' }, 403)

    return handler(req)
  }

  return [
    {
      handler: guard(async (req) => {
        const resolved = resolveBackupConfig(env())
        const rows = (
          await req.payload.find({
            collection: rt.runsSlug as CollectionSlug,
            depth: 0,
            limit: 30,
            overrideAccess: true,
            pagination: false,
            sort: '-startedAt',
          })
        ).docs as unknown as Record<string, any>[]
        const lastGood = rows.find((row) => row.status === 'succeeded' || row.status === 'partial')
        const staleMs = 36 * 3_600_000

        return json({
          configured: resolved.config !== null,
          destination: resolved.config
            ? { bucket: resolved.config.s3.bucket, endpoint: new URL(resolved.config.s3.endpoint).host, prefix: resolved.config.prefix }
            : null,
          filesSynced: Boolean(rt.bucket?.()),
          hourUtc: resolved.config?.hourUtc ?? rt.hourUtc,
          missing: resolved.missing,
          required: BACKUP_REQUIRED_VARS,
          retention: rt.retention,
          runs: rows.map(publicRun),
          stale: resolved.config !== null && (!lastGood || rt.now().getTime() - new Date(lastGood.finishedAt ?? lastGood.startedAt).getTime() > staleMs),
        })
      }),
      method: 'get',
      path: '/backups/status',
    },
    {
      // Starts a run (or carries on the running one) and works on it for a few seconds; the hourly
      // cron finishes anything bigger.
      handler: guard(async (req) => {
        const outcome = await stepBackup(req.payload, rt, { budgetMs: manualBudgetMs, trigger: 'manual' })
        if (outcome.state === 'unconfigured') return json({ error: 'Backups are not configured.', outcome }, 409)
        if (outcome.state === 'finished') await purgeBackups(req.payload, rt, { budgetMs: 5_000 }).catch(() => undefined)

        return json({ outcome })
      }),
      method: 'post',
      path: '/backups/run',
    },
    {
      // Time-limited links to a run's encrypted export (manifest and parts); the files are
      // mirrored under files/ and are not part of it.
      handler: guard(async (req) => {
        const runId = req.searchParams?.get('run') ?? ''
        if (!RUN_ID_PATTERN.test(runId)) return json({ error: 'Unknown run.' }, 404)
        const destination = await openDestination(rt).catch(() => null)
        if (!destination) return json({ error: 'Backups are not configured.' }, 409)
        const row = (
          await req.payload.find({
            collection: rt.runsSlug as CollectionSlug,
            depth: 0,
            limit: 1,
            overrideAccess: true,
            where: { runId: { equals: runId } },
          })
        ).docs[0] as unknown as Record<string, any> | undefined
        if (!row || row.purgedAt || (row.status !== 'succeeded' && row.status !== 'partial')) return json({ error: 'That export is not available.' }, 404)

        const { config, s3 } = destination
        const prefix = runPrefix(config.prefix, runId)
        const expires = 900
        const manifestResponse = await s3.get(`${prefix}manifest.json`)
        if (!manifestResponse) return json({ error: 'That export is not available.' }, 404)
        const manifest = (await manifestResponse.json()) as {
          collections: { parts: { key: string }[]; slug: string }[]
          globals: null | { key: string }
        }
        const keys = [
          `${prefix}manifest.json`,
          ...(manifest.globals ? [manifest.globals.key] : []),
          ...manifest.collections.flatMap((collection) => collection.parts.map((part) => part.key)),
        ].filter((key) => key.startsWith(prefix))
        const files = await Promise.all(keys.map(async (key) => ({ name: key.slice(prefix.length), url: await s3.presignGet(key, expires) })))

        return json({ expiresInSeconds: expires, files, runId })
      }),
      method: 'get',
      path: '/backups/download',
    },
  ]
}

export type { Payload }
