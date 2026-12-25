import type { Payload } from 'payload'

import type { ResolvedBackupConfig } from './config'
import type { RetentionPolicy } from './retention'

/** The part of an R2 bucket the backups use. The `R2Bucket` binding fits: paged with `cursor`. */
export type R2Like = {
  get(
    key: string,
    options?: { range?: { length: number; offset: number } },
  ): Promise<null | {
    arrayBuffer(): Promise<ArrayBuffer>
    body: ReadableStream<Uint8Array>
    httpMetadata?: { contentType?: string }
    size: number
  }>
  list(options?: { cursor?: string; limit?: number; prefix?: string }): Promise<{
    cursor?: string
    objects: { key: string; size: number; uploaded: Date }[]
    truncated: boolean
  }>
}

export type BackupMail = { subject: string; text: string }

export type BackupRuntime = {
  /** Sends the failure email. Never throws into the run. */
  alert?: (payload: Payload, mail: BackupMail) => Promise<void>
  bucket?: () => R2Like | undefined
  config: () => ResolvedBackupConfig | null
  /** Collection slugs left out of the export (plus anything starting `payload-`). */
  exclude: string[]
  fetch?: typeof fetch
  hourUtc: number
  /** Largest file the sync will copy; bigger ones are listed as skipped in the run. */
  maxFileBytes: number
  now: () => Date
  /** Uncompressed bytes at which an export part is cut. */
  /** Documents read per query while exporting. */
  pageSize: number
  partBytes: number
  retention: RetentionPolicy
  runsSlug: string
}

export type RunStatus = 'failed' | 'partial' | 'running' | 'succeeded'

export type RunState = {
  collections: string[]
  ci: number
  exported: Record<string, { docs: number; parts: { bytes: number; docs: number; key: string }[] }>
  failures: number
  files: {
    /** The last key fully handled. */
    after: null | string
    /** Where the page being worked on starts (R2's opaque cursor); null for the first page. */
    cursor?: null | string
    bytes: number
    checked: number
    copied: number
    done: boolean
    errors: string[]
    failed: number
    skipped: number
  }
  globals: string[]
  globalsPart?: { bytes: number; key: string }
  inflight?: { key: string; uploadId: string }
  lastError?: string
  lastId: null | number | string
  leaseUntil?: string
  part: number
  phase: 'db' | 'files' | 'globals' | 'manifest'
}
