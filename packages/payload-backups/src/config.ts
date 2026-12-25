import type { S3Options } from './s3'

export type BackupEnv = Record<string, string | undefined>

/** Required together; with none of them set the backups stay off and harmless. */
export const BACKUP_REQUIRED_VARS = [
  'BACKUP_S3_ENDPOINT',
  'BACKUP_S3_BUCKET',
  'BACKUP_S3_ACCESS_KEY_ID',
  'BACKUP_S3_SECRET_ACCESS_KEY',
  'BACKUP_ENCRYPTION_KEY',
] as const

export const BACKUP_OPTIONAL_VARS = ['BACKUP_S3_REGION', 'BACKUP_S3_PREFIX', 'BACKUP_ALERT_EMAIL', 'BACKUP_HOUR_UTC'] as const
export const BACKUP_ENV_NAMES = [...BACKUP_REQUIRED_VARS, ...BACKUP_OPTIONAL_VARS] as const

/** Optional: BACKUP_S3_REGION (default us-east-1), BACKUP_S3_PREFIX (default mission-control/), BACKUP_ALERT_EMAIL, BACKUP_HOUR_UTC. */
export type ResolvedBackupConfig = {
  alertEmail?: string
  encryptionKey: string
  hourUtc?: number
  /** Always ends with `/` (or is empty). */
  prefix: string
  s3: Omit<S3Options, 'fetch'>
}

export type BackupConfigResult = { config: ResolvedBackupConfig; missing: [] } | { config: null; missing: string[] }

const clean = (value: string | undefined) => {
  const trimmed = value?.trim()

  return trimmed ? trimmed : undefined
}

export const resolveBackupConfig = (env: BackupEnv): BackupConfigResult => {
  const missing = BACKUP_REQUIRED_VARS.filter((name) => !clean(env[name])) as string[]
  if (missing.length > 0) return { config: null, missing }

  const prefixRaw = clean(env.BACKUP_S3_PREFIX) ?? 'mission-control/'
  const prefix = prefixRaw.replace(/^\/+/, '')
  const hour = Number(clean(env.BACKUP_HOUR_UTC))

  return {
    config: {
      alertEmail: clean(env.BACKUP_ALERT_EMAIL),
      encryptionKey: clean(env.BACKUP_ENCRYPTION_KEY)!,
      hourUtc: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : undefined,
      prefix: prefix && !prefix.endsWith('/') ? `${prefix}/` : prefix,
      s3: {
        accessKeyId: clean(env.BACKUP_S3_ACCESS_KEY_ID)!,
        bucket: clean(env.BACKUP_S3_BUCKET)!,
        endpoint: clean(env.BACKUP_S3_ENDPOINT)!,
        region: clean(env.BACKUP_S3_REGION) ?? 'us-east-1',
        secretAccessKey: clean(env.BACKUP_S3_SECRET_ACCESS_KEY)!,
      },
    },
    missing: [],
  }
}
