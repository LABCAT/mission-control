import { getPayload } from 'payload'

import { BACKUP_REQUIRED_VARS, createS3, resolveBackupConfig } from '@mission-control/payload-backups'
import { restoreBackup } from '@mission-control/payload-backups/restore'

import config from './payload.config'

/**
 * Restore an off-site backup into an EMPTY, freshly migrated database (and, optionally, an empty
 * bucket). See docs/BACKUPS.md.
 *
 *   BACKUP_*=... DATABASE_URL=... PAYLOAD_SECRET=... pnpm --filter cms restore:backup
 *
 * Optional: RESTORE_RUN_ID (default: the newest run), and RESTORE_FILES_* to also restore the
 * uploaded files into a bucket (S3 API, e.g. an R2 API token):
 * RESTORE_FILES_ENDPOINT, RESTORE_FILES_BUCKET, RESTORE_FILES_ACCESS_KEY_ID,
 * RESTORE_FILES_SECRET_ACCESS_KEY, RESTORE_FILES_REGION (default auto).
 */
if (process.env.RESTORE_CONFIRM !== '1') {
  throw new Error(`Refusing to restore. Set RESTORE_CONFIRM=1 to restore into ${new URL(process.env.DATABASE_URL ?? 'postgres://unset').host}.`)
}

const resolved = resolveBackupConfig(process.env)
if (!resolved.config) throw new Error(`Set ${BACKUP_REQUIRED_VARS.join(', ')} (missing: ${resolved.missing.join(', ')}).`)

const env = process.env
const filesTarget = env.RESTORE_FILES_BUCKET
  ? createS3({
      accessKeyId: env.RESTORE_FILES_ACCESS_KEY_ID ?? '',
      bucket: env.RESTORE_FILES_BUCKET,
      endpoint: env.RESTORE_FILES_ENDPOINT ?? '',
      region: env.RESTORE_FILES_REGION ?? 'auto',
      secretAccessKey: env.RESTORE_FILES_SECRET_ACCESS_KEY ?? '',
    })
  : undefined

const payload = await getPayload({ config })
const result = await restoreBackup({
  encryptionKey: resolved.config.encryptionKey,
  filesTarget,
  log: (message) => console.log(message),
  payload,
  prefix: resolved.config.prefix,
  runId: env.RESTORE_RUN_ID || undefined,
  source: createS3(resolved.config.s3),
})

console.log(JSON.stringify({ ...result, collections: result.collections }, null, 2))
if (result.dangling.length > 0 || result.fileErrors.length > 0) {
  console.warn('Some links or files could not be restored; see "dangling" and "fileErrors" above.')
}
process.exit(0)
