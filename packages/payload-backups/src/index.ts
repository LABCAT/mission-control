import type { Config, Plugin, TaskConfig } from 'payload'

import { backupRunsCollection, DEFAULT_RUNS_SLUG } from './collection'
import { resolveBackupConfig, type BackupEnv } from './config'
import { backupEndpoints } from './endpoints'
import { DEFAULT_RETENTION, type RetentionPolicy } from './retention'
import { purgeBackups, safeMessage, stepBackup } from './runner'
import type { BackupRuntime, R2Like } from './types'

export * from './collection'
export * from './config'
export * from './crypto'
export * from './export'
export * from './files'
export * from './retention'
export * from './runner'
export * from './s3'
export * from './types'

export const BACKUPS_VIEW_COMPONENT_PATH = '@mission-control/payload-backups/client#BackupsView'
export const BACKUPS_VIEW_PATH = '/backups'
export const BACKUP_TASK_SLUG = 'backup-tick'

export type PayloadBackupsOptions = {
  /** Who may see the status page and start a run. Defaults to `role === 'super-admin'`. */
  access?: (user: unknown) => boolean
  /** Who gets the failure email, besides BACKUP_ALERT_EMAIL. */
  alertRecipients?: (payload: import('payload').Payload) => Promise<string[]>
  /** The R2 bucket whose files are mirrored (the `MEDIA` binding). Without it only the database is backed up. */
  bucket?: () => R2Like | undefined
  /** Turn the plugin off without removing it from the config. Defaults to true. */
  enabled?: boolean
  /** Read per call, never at module scope. Defaults to `process.env`. */
  env?: () => BackupEnv
  exclude?: string[]
  /** Replaces `fetch` for the destination. Tests only. */
  fetch?: typeof fetch
  /** Hour (UTC) after which the daily run starts. Defaults to 14 (early morning in New Zealand). */
  hourUtc?: number
  maxFileBytes?: number
  /** Wall-clock budget of one "Back up now" request. */
  manualBudgetMs?: number
  pageSize?: number
  partBytes?: number
  /** The jobs queue the hourly cron drives. Defaults to `hourly`. */
  queue?: string
  retention?: RetentionPolicy
  runsSlug?: string
  /** Wall-clock budget of one cron tick. */
  tickBudgetMs?: number
}

const defaultAccess = (user: unknown) => (user as { role?: string } | null | undefined)?.role === 'super-admin'

/**
 * Off-site backups (PJ-114). Adds a hidden run-log collection, `/api/backups/*` endpoints, the
 * admin page `/admin/backups` and an hourly task. The task starts the daily run, carries an
 * unfinished one on (it saves a cursor, so a big export spans several ticks) and prunes old
 * exports. Until the BACKUP_* variables are set it does nothing.
 */
export const payloadBackups =
  (options: PayloadBackupsOptions = {}): Plugin =>
  (incoming: Config): Config => {
    if (options.enabled === false) return incoming

    const env = options.env ?? (() => (typeof process === 'undefined' ? {} : (process.env as BackupEnv)))
    const isAllowed = options.access ?? defaultAccess
    const runsSlug = options.runsSlug ?? DEFAULT_RUNS_SLUG
    const runtime: BackupRuntime = {
      alert: async (payload, mail) => {
        const config = resolveBackupConfig(env()).config
        const recipients = new Set([...(config?.alertEmail ? [config.alertEmail] : []), ...((await options.alertRecipients?.(payload)) ?? [])])
        if (recipients.size === 0) return
        await payload.sendEmail({ subject: mail.subject, text: mail.text, to: [...recipients].join(',') })
      },
      bucket: options.bucket,
      config: () => resolveBackupConfig(env()).config,
      exclude: options.exclude ?? [],
      fetch: options.fetch,
      hourUtc: options.hourUtc ?? 14,
      maxFileBytes: options.maxFileBytes ?? 500 * 1024 * 1024,
      now: () => new Date(),
      pageSize: options.pageSize ?? 100,
      partBytes: options.partBytes ?? 4 * 1024 * 1024,
      retention: options.retention ?? DEFAULT_RETENTION,
      runsSlug,
    }
    // The configured hour wins over the code default.
    const hourFromEnv = () => resolveBackupConfig(env()).config?.hourUtc
    const live = { ...runtime, get hourUtc() { return hourFromEnv() ?? options.hourUtc ?? 14 } } as BackupRuntime

    const tick: TaskConfig = {
      slug: BACKUP_TASK_SLUG,
      handler: async ({ req }) => {
        try {
          const budget = options.tickBudgetMs ?? 25_000
          await stepBackup(req.payload, live, { budgetMs: budget, trigger: 'schedule' })
          await purgeBackups(req.payload, live, { budgetMs: 10_000 })
        } catch (error) {
          // A failing backup must not fail the jobs queue; the run row and the email carry it.
          req.payload.logger.error(`Backup tick failed: ${safeMessage(error)}`)
        }

        return { output: {} }
      },
      schedule: [{ cron: '0 0 * * * *', queue: options.queue ?? 'hourly' }],
    }

    return {
      ...incoming,
      admin: {
        ...incoming.admin,
        components: {
          ...incoming.admin?.components,
          views: { ...incoming.admin?.components?.views, backups: { Component: BACKUPS_VIEW_COMPONENT_PATH, path: BACKUPS_VIEW_PATH } },
        },
      },
      collections: [...(incoming.collections ?? []), backupRunsCollection(runsSlug, ({ req }) => isAllowed(req.user))],
      endpoints: [...(incoming.endpoints ?? []), ...backupEndpoints(live, { env, isAllowed, manualBudgetMs: options.manualBudgetMs ?? 15_000 })],
      jobs: { ...incoming.jobs, tasks: [...(incoming.jobs?.tasks ?? []), tick] },
    }
  }
