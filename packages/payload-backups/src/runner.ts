import type { CollectionSlug, Payload } from 'payload'

import { importBackupKey, bytesToHex, type BackupKey } from './crypto'
import { exportableCollections, partKey, readGlobals, readPart, uploadPart } from './export'
import { copyFile, destinationIndex, FILE_PAGE, needsCopy } from './files'
import { selectRetained } from './retention'
import { createS3, type S3Client } from './s3'
import type { BackupRuntime, RunState, RunStatus } from './types'

type Row = Record<string, any> & { id: number | string }

export const MAX_FAILURES = 3 // attempts within one run before it is marked failed
export const RUN_ID_PATTERN = /^\d{8}T\d{6}Z-[a-z0-9]{6}$/
const DAY = 86_400_000

export type StepOutcome =
  | { state: 'busy' | 'idle' | 'unconfigured' }
  | { error?: string; runId: string; state: 'failed' | 'finished' | 'progress' }

export const newRunId = (now: Date) => {
  const random = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('')

  return `${now.toISOString().replace(/[:-]|\.\d{3}/g, '')}-${random}`
}

export const runPrefix = (prefix: string, runId: string) => `${prefix}db/${runId}/`
export const filesPrefixOf = (prefix: string) => `${prefix}files/`

/** What goes in a run row and an email: short, and never a key or a secret. */
export const safeMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300)

const emptyState = (payload: Payload, rt: BackupRuntime): RunState => ({
  ci: 0,
  collections: exportableCollections(payload, [...rt.exclude, rt.runsSlug]),
  exported: {},
  failures: 0,
  files: { after: null, bytes: 0, cursor: null, checked: 0, copied: 0, done: false, errors: [], failed: 0, skipped: 0 },
  globals: (payload.config.globals ?? []).map((global) => global.slug),
  lastId: null,
  part: 1,
  phase: 'db',
})

const find = async (payload: Payload, rt: BackupRuntime, args: Record<string, unknown>) =>
  (
    await payload.find({
      collection: rt.runsSlug as CollectionSlug,
      depth: 0,
      overrideAccess: true,
      pagination: false,
      ...args,
    } as never)
  ).docs as unknown as Row[]

const save = async (payload: Payload, rt: BackupRuntime, id: number | string, data: Record<string, unknown>) => {
  await payload.update({ collection: rt.runsSlug as CollectionSlug, data: data as never, id, overrideAccess: true })
}

const counters = (state: RunState) => ({
  dbBytes: Object.values(state.exported).reduce((sum, c) => sum + c.parts.reduce((s, p) => s + p.bytes, 0), 0) + (state.globalsPart?.bytes ?? 0),
  dbDocs: Object.values(state.exported).reduce((sum, c) => sum + c.docs, 0),
  filesBytes: state.files.bytes,
  filesChecked: state.files.checked,
  filesCopied: state.files.copied,
  filesFailed: state.files.failed + state.files.skipped,
})

const persist = (payload: Payload, rt: BackupRuntime, run: Row, state: RunState, extra: Record<string, unknown> = {}) =>
  save(payload, rt, run.id, { ...counters(state), lastStepAt: rt.now().toISOString(), phase: state.phase, state, ...extra })

const mailFailure = async (payload: Payload, rt: BackupRuntime, run: Row, message: string) => {
  try {
    await rt.alert?.(payload, {
      subject: `Backup ${run.runId} failed`,
      text: `The off-site backup run ${run.runId} failed.\n\n${message}\n\nOpen /admin/backups for the last runs. The next scheduled attempt is tomorrow; "Back up now" tries again straight away.`,
    })
    await save(payload, rt, run.id, { alertedAt: rt.now().toISOString() })
  } catch {
    // An alert that can't be sent must not break the run; the status page still shows the failure.
  }
}

/** Reads the destination from the config, or null when backups aren't configured. */
export const openDestination = async (rt: BackupRuntime) => {
  const config = rt.config()
  if (!config) return null
  const key = await importBackupKey(config.encryptionKey)

  return { config, key, s3: createS3({ ...config.s3, fetch: rt.fetch }) }
}

const isDue = async (payload: Payload, rt: BackupRuntime, now: Date) => {
  if (now.getUTCHours() < rt.hourUtc) return false
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const recent = await find(payload, rt, { limit: 20, where: { startedAt: { greater_than_equal: today.toISOString() } } })
  if (recent.some((run) => run.status === 'succeeded' || run.status === 'partial')) return false

  // A run that failed has already tried three times: the next scheduled attempt is tomorrow (a manual one is not held back).
  return !recent.some((run) => run.status === 'failed')
}

type Context = { deadline: number; key: BackupKey; payload: Payload; rt: BackupRuntime; run: Row; s3: S3Client; prefix: string; state: RunState }

/** One bounded piece of work. Returns true when the run has nothing left to do. */
const unit = async (c: Context): Promise<boolean> => {
  const { payload, rt, run, s3, state } = c
  const base = runPrefix(c.prefix, run.runId)

  if (state.phase === 'db') {
    const slug = state.collections[state.ci]
    if (!slug) {
      state.phase = 'globals'
      return false
    }
    const { done, last, lines } = await readPart(payload, slug, state.lastId, rt.partBytes, rt.pageSize)
    const entry = (state.exported[slug] ??= { docs: 0, parts: [] })
    if (lines.length > 0) {
      const key = partKey(base, slug, state.part)
      const bytes = await uploadPart(s3, c.key, key, lines)
      entry.parts.push({ bytes, docs: lines.length, key })
      entry.docs += lines.length
      state.part += 1
    }
    state.lastId = last
    if (done) {
      state.ci += 1
      state.lastId = null
      state.part = 1
    }
    return false
  }

  if (state.phase === 'globals') {
    if (state.globals.length > 0) {
      const key = `${base}globals.ndjson.gz.enc`
      state.globalsPart = { bytes: await uploadPart(s3, c.key, key, await readGlobals(payload, state.globals)), key }
    }
    state.phase = 'files'
    return false
  }

  if (state.phase === 'files') {
    const bucket = rt.bucket?.()
    if (!bucket) {
      state.files.done = true
      state.phase = 'manifest'
      return false
    }
    const filesPrefix = filesPrefixOf(c.prefix)
    if (state.inflight) {
      // A multipart upload left by a run that was cut off: throw it away, the file restarts.
      await s3.abortMultipart(state.inflight.key, state.inflight.uploadId).catch(() => undefined)
      state.inflight = undefined
    }
    // A page is listed by R2's cursor; a tick that runs out of time mid-page lists it again and
    // skips what `after` says was done.
    const listed = await bucket.list({ cursor: state.files.cursor ?? undefined, limit: FILE_PAGE })
    const seen = state.files.after === null ? -1 : listed.objects.findIndex((object) => object.key === state.files.after)
    const pending = listed.objects.slice(seen + 1)
    if (pending.length === 0) {
      if (listed.truncated && listed.cursor) state.files.cursor = listed.cursor
      else {
        state.files.done = true
        state.phase = 'manifest'
      }
      return false
    }
    const last = pending[pending.length - 1]!.key
    const copies = await destinationIndex(s3, filesPrefix, state.files.after, last)
    let consecutive = 0
    let handled = 0
    let finishedPage = true
    for (const file of pending) {
      // At least one file per piece, so a tick that is already out of time still moves on.
      if (handled++ > 0 && Date.now() >= c.deadline) {
        finishedPage = false
        break
      }
      state.files.checked += 1
      if (file.size > rt.maxFileBytes) {
        state.files.skipped += 1
        if (state.files.errors.length < 5) state.files.errors.push(`${file.key}: larger than ${rt.maxFileBytes} bytes, not copied`)
      } else if (needsCopy(file, copies.get(file.key))) {
        try {
          if (
            await copyFile(bucket, s3, c.key, filesPrefix, file, async (inflight) => {
              state.inflight = inflight
              await persist(payload, rt, run, state)
            })
          ) {
            state.files.copied += 1
            state.files.bytes += file.size
          }
          consecutive = 0
        } catch (error) {
          state.files.failed += 1
          if (state.files.errors.length < 5) state.files.errors.push(`${file.key}: ${safeMessage(error)}`)
          if (++consecutive >= 5) throw new Error(`Copying files keeps failing: ${safeMessage(error)}`, { cause: error })
        }
      }
      state.files.after = file.key
    }
    if (finishedPage) {
      if (listed.truncated && listed.cursor) state.files.cursor = listed.cursor
      else {
        state.files.done = true
        state.phase = 'manifest'
      }
    }
    return false
  }

  // manifest: its presence marks the export complete.
  const now = rt.now()
  const manifest = {
    collections: state.collections.map((slug) => ({ docs: state.exported[slug]?.docs ?? 0, parts: state.exported[slug]?.parts ?? [], slug })),
    createdAt: run.startedAt,
    files: { ...state.files, errors: undefined, prefix: filesPrefixOf(c.prefix) },
    finishedAt: now.toISOString(),
    format: 1,
    globals: state.globalsPart ? { ...state.globalsPart, slugs: state.globals } : null,
    keyFingerprint: bytesToHex(c.key.fingerprint),
    runId: run.runId,
  }
  await s3.put(`${base}manifest.json`, { body: new TextEncoder().encode(JSON.stringify(manifest, null, 2)), contentType: 'application/json' })
  const problems = state.files.failed + state.files.skipped
  const status: RunStatus = problems > 0 ? 'partial' : 'succeeded'
  const error = problems > 0 ? `${problems} file(s) not copied: ${state.files.errors.join('; ')}`.slice(0, 1000) : null
  await persist(payload, rt, run, state, { error, finishedAt: now.toISOString(), phase: 'done', status })
  if (status === 'partial') await mailFailure(payload, rt, run, error ?? 'Some files were not copied.')

  return true
}

/**
 * One tick of the backup. Starts a run when one is due (or `trigger` is manual), then works on the
 * running one until `budgetMs` is spent, saving its cursor after every piece, so a run that does
 * not fit in one invocation carries on from the next tick. Never throws: failures are recorded
 * on the run and emailed.
 */
export const stepBackup = async (
  payload: Payload,
  rt: BackupRuntime,
  { budgetMs, trigger }: { budgetMs: number; trigger: 'manual' | 'schedule' },
): Promise<StepOutcome> => {
  const destination = await openDestination(rt).catch(() => null)
  if (!destination) return { state: 'unconfigured' }
  const { config, key, s3 } = destination
  const now = rt.now()
  const deadline = Date.now() + budgetMs

  let run: Row | undefined = (await find(payload, rt, { limit: 1, sort: "-startedAt", where: { status: { equals: "running" } } }))[0]

  if (run) {
    const leaseUntil = (run.state as RunState | null)?.leaseUntil
    if (leaseUntil && new Date(leaseUntil).getTime() > now.getTime()) return { state: 'busy' }
    if (now.getTime() - new Date(run.startedAt).getTime() > 3 * DAY) {
      const message = 'The run did not finish in 3 days and was stopped.'
      await save(payload, rt, run.id, { error: message, finishedAt: now.toISOString(), status: 'failed' })
      await mailFailure(payload, rt, run, message)
      run = undefined
    }
  }

  if (!run) {
    if (trigger === 'schedule' && !(await isDue(payload, rt, now))) return { state: 'idle' }
    const state = emptyState(payload, rt)
    run = (await payload.create({
      collection: rt.runsSlug as CollectionSlug,
      data: { phase: 'db', runId: newRunId(now), startedAt: now.toISOString(), state, status: 'running', trigger } as never,
      overrideAccess: true,
    })) as unknown as Row
  }

  const state = (run.state ?? emptyState(payload, rt)) as RunState
  state.leaseUntil = new Date(Date.now() + budgetMs + 60_000).toISOString()
  await persist(payload, rt, run, state)

  const context: Context = { deadline, key, payload, prefix: config.prefix, rt, run, s3, state }
  try {
    do {
      if (await unit(context)) return { runId: run.runId, state: 'finished' }
      state.failures = 0
      await persist(payload, rt, run, state)
    } while (Date.now() < deadline)
    state.leaseUntil = undefined
    await persist(payload, rt, run, state)

    return { runId: run.runId, state: 'progress' }
  } catch (error) {
    const message = safeMessage(error)
    state.failures += 1
    state.lastError = message
    state.leaseUntil = undefined
    if (state.failures >= MAX_FAILURES) {
      await persist(payload, rt, run, state, { error: message, finishedAt: rt.now().toISOString(), status: 'failed' })
      await mailFailure(payload, rt, run, message)

      return { error: message, runId: run.runId, state: 'failed' }
    }
    await persist(payload, rt, run, state, { error: `${message} (attempt ${state.failures} of ${MAX_FAILURES}, will retry)` })

    return { error: message, runId: run.runId, state: 'progress' }
  }
}

/**
 * Deletes the exports retention no longer keeps (and what a failed run left behind after a day),
 * only ever under `<prefix>db/<runId>/` of a run recorded here. `files/` is never touched.
 */
export const purgeBackups = async (payload: Payload, rt: BackupRuntime, { budgetMs }: { budgetMs: number }) => {
  const destination = await openDestination(rt).catch(() => null)
  if (!destination) return { purged: 0 }
  const { config, s3 } = destination
  const now = rt.now()
  const deadline = Date.now() + budgetMs
  const rows = await find(payload, rt, { limit: 1000, sort: '-startedAt', where: { purgedAt: { exists: false }, status: { not_equals: 'running' } } })
  const good = rows.filter((row) => row.status === 'succeeded' || row.status === 'partial')
  const keep = selectRetained(
    good.map((row) => ({ at: new Date(row.finishedAt ?? row.startedAt), id: String(row.id) })),
    rt.retention,
  )
  const doomed = rows.filter((row) =>
    row.status === 'failed' ? now.getTime() - new Date(row.startedAt).getTime() > DAY : !keep.has(String(row.id)),
  )
  let purged = 0

  for (const row of doomed) {
    if (!RUN_ID_PATTERN.test(String(row.runId))) continue
    const prefix = runPrefix(config.prefix, row.runId)
    for (;;) {
      if (Date.now() >= deadline) return { purged }
      const page = await s3.list({ maxKeys: 200, prefix })
      if (page.objects.length === 0) break
      for (const object of page.objects) {
        if (!object.key.startsWith(prefix)) continue
        if (Date.now() >= deadline) return { purged }
        await s3.delete(object.key)
      }
    }
    await save(payload, rt, row.id, { purgedAt: now.toISOString() })
    purged += 1
  }

  return { purged }
}
