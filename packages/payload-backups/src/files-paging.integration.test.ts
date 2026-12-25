import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { generateBackupKey } from './crypto'
import { resolveBackupConfig } from './config'
import { DEFAULT_RETENTION } from './retention'
import { stepBackup } from './runner'
import { bootBackupPayload } from './test/boot'
import { fakeR2, fakeS3 } from './test/fakes'

const ENV = {
  BACKUP_ENCRYPTION_KEY: generateBackupKey(),
  BACKUP_S3_ACCESS_KEY_ID: 'id',
  BACKUP_S3_BUCKET: 'dest',
  BACKUP_S3_ENDPOINT: 'https://s3.example.com',
  BACKUP_S3_SECRET_ACCESS_KEY: 'secret',
}

describe('file sync over many pages', () => {
  let harness: Awaited<ReturnType<typeof bootBackupPayload>>
  beforeAll(async () => {
    harness = await bootBackupPayload()
  })
  afterAll(async () => {
    await harness?.destroy()
  })

  it('copies every object of a bucket bigger than one list page exactly once, across ticks @S-402', async () => {
    const fake = fakeS3()
    const r2 = fakeR2()
    const total = 450 // FILE_PAGE is 200: three pages
    for (let i = 0; i < total; i++) r2.put(`f/${String(i).padStart(4, '0')}.txt`, `file ${i}`, new Date('2027-01-01T00:00:00Z'))
    fake.state.clock = () => new Date('2027-01-20T15:00:00Z')

    const rt = {
      bucket: () => r2.bucket,
      config: () => resolveBackupConfig(ENV).config,
      exclude: [],
      fetch: fake.fetch,
      hourUtc: 14,
      maxFileBytes: 1_000_000,
      now: () => new Date('2027-01-20T15:00:00Z'),
      pageSize: 100,
      partBytes: 4_000_000,
      retention: DEFAULT_RETENTION,
      runsSlug: 'backup-runs',
    }
    let ticks = 0
    for (;;) {
      // One file per tick at most once the budget is spent, so the cursor is exercised hard.
      const outcome = await stepBackup(harness.payload, rt, { budgetMs: 1, trigger: 'schedule' })
      if (outcome.state === 'finished') break
      expect(outcome.state).toBe('progress')
      if (++ticks > 2000) throw new Error('did not finish')
    }

    const run = (await harness.payload.find({ collection: 'backup-runs', limit: 1, overrideAccess: true })).docs[0]!
    expect(run).toMatchObject({ filesChecked: total, filesCopied: total, filesFailed: 0, status: 'succeeded' })
    const puts = fake.requests.filter((r) => r.method === 'PUT' && r.url.pathname.includes('/files/f/'))
    expect(puts).toHaveLength(total)
    expect(new Set(puts.map((r) => r.url.pathname)).size).toBe(total)
  }, 300_000)
})
