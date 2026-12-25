import type { Payload, PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { generateBackupKey } from './crypto'
import { BACKUP_TASK_SLUG, BACKUPS_VIEW_COMPONENT_PATH, payloadBackups } from './index'
import { bootBackupPayload } from './test/boot'
import { fakeR2, fakeS3 } from './test/fakes'

const fake = fakeS3()
const r2 = fakeR2()
let env: Record<string, string | undefined> = {}
const mails: { subject: string; to: string }[] = []

const user = (role: string) => ({ collection: 'users', id: 1, role })

describe('payloadBackups plugin', () => {
  let harness: Awaited<ReturnType<typeof bootBackupPayload>>
  let payload: Payload

  const call = async (path: string, method: string, who: unknown, query = '') => {
    const endpoint = payload.config.endpoints!.find((e) => e.path === path && e.method === method)!
    const response = await endpoint.handler({
      payload,
      searchParams: new URLSearchParams(query),
      user: who,
    } as unknown as PayloadRequest)

    return { body: (await response.json()) as Record<string, any>, status: response.status }
  }

  beforeAll(async () => {
    harness = await bootBackupPayload(
      payloadBackups({
        alertRecipients: async () => ['ops@example.com'],
        bucket: () => r2.bucket,
        env: () => env,
        fetch: fake.fetch,
        manualBudgetMs: 30_000,
        pageSize: 5,
      }),
    )
    payload = harness.payload
    ;(payload as unknown as { sendEmail: unknown }).sendEmail = async (mail: { subject: string; to: string }) => {
      mails.push(mail)
    }
    await payload.create({ collection: 'users', data: { email: 'a@example.com', password: 'pw-for-tests-1', role: 'super-admin' } })
    r2.put('doc.pdf', 'hello')
  })

  afterAll(async () => {
    await harness?.destroy()
  })

  it('registers the run log, endpoints, admin page and hourly task, and the page is in the import map @S-402', async () => {
    expect(payload.config.collections.map((c) => c.slug)).toContain('backup-runs')
    expect(payload.config.endpoints!.map((e) => `${e.method} ${e.path}`)).toEqual(
      expect.arrayContaining(['get /backups/status', 'post /backups/run', 'get /backups/download']),
    )
    expect(payload.config.admin.components!.views).toMatchObject({ backups: { Component: BACKUPS_VIEW_COMPONENT_PATH, path: '/backups' } })
    const task = payload.config.jobs.tasks!.find((t) => t.slug === BACKUP_TASK_SLUG)!
    expect(task.schedule).toEqual([{ cron: '0 0 * * * *', queue: 'hourly' }])
  })

  it('is off and harmless until configured: the hourly task writes nothing @S-401', async () => {
    env = {}
    const task = payload.config.jobs.tasks!.find((t) => t.slug === BACKUP_TASK_SLUG)!
    await expect((task.handler as (a: unknown) => Promise<unknown>)({ req: { payload } })).resolves.toEqual({ output: {} })
    expect((await payload.count({ collection: 'backup-runs', overrideAccess: true })).totalDocs).toBe(0)
    expect(fake.requests).toHaveLength(0)
  })

  it('answers only super admins @S-402', async () => {
    expect((await call('/backups/status', 'get', null)).status).toBe(401)
    for (const [path, method] of [['/backups/status', 'get'], ['/backups/run', 'post'], ['/backups/download', 'get']] as const) {
      expect((await call(path, method, user('user'))).status, path).toBe(403)
    }
    expect((await call('/backups/run', 'post', user('user'))).status).toBe(403)
    expect((await payload.count({ collection: 'backup-runs', overrideAccess: true })).totalDocs).toBe(0)
  })

  it('shows what is missing while unconfigured, and refuses to run @S-402', async () => {
    const status = await call('/backups/status', 'get', user('super-admin'))
    expect(status.status).toBe(200)
    expect(status.body).toMatchObject({ configured: false, runs: [] })
    expect(status.body.missing).toContain('BACKUP_ENCRYPTION_KEY')
    expect((await call('/backups/run', 'post', user('super-admin'))).status).toBe(409)
  })

  it('backs up now, lists the run with sizes and hands out time-limited download links @S-402', async () => {
    env = {
      BACKUP_ENCRYPTION_KEY: generateBackupKey(),
      BACKUP_S3_ACCESS_KEY_ID: 'id',
      BACKUP_S3_BUCKET: 'dest',
      BACKUP_S3_ENDPOINT: 'https://s3.example.com',
      BACKUP_S3_SECRET_ACCESS_KEY: 'very-secret-value',
    }
    const run = await call('/backups/run', 'post', user('super-admin'))
    expect(run.body.outcome).toMatchObject({ state: 'finished' })

    const status = await call('/backups/status', 'get', user('super-admin'))
    expect(status.body).toMatchObject({ configured: true, destination: { bucket: 'dest', endpoint: 's3.example.com' }, filesSynced: true })
    expect(status.body.runs).toHaveLength(1)
    expect(status.body.runs[0]).toMatchObject({ filesCopied: 1, status: 'succeeded', trigger: 'manual' })
    expect(status.body.runs[0].dbBytes).toBeGreaterThan(0)
    // Neither the secret nor the resume cursor leaves the server.
    expect(JSON.stringify(status.body)).not.toContain('very-secret-value')
    expect(JSON.stringify(status.body)).not.toContain('"state"')

    const runId = status.body.runs[0].runId
    const download = await call('/backups/download', 'get', user('super-admin'), `run=${runId}`)
    expect(download.status).toBe(200)
    expect(download.body.expiresInSeconds).toBe(900)
    const names = (download.body.files as { name: string; url: string }[]).map((f) => f.name)
    expect(names).toContain('manifest.json')
    expect(names.some((n) => n.startsWith('users/'))).toBe(true)
    for (const file of download.body.files as { url: string }[]) expect(file.url).toMatch(/X-Amz-Signature=[0-9a-f]{64}/)

    expect((await call('/backups/download', 'get', user('super-admin'), 'run=../../etc')).status).toBe(404)
    expect((await call('/backups/download', 'get', user('super-admin'), 'run=20270101T000000Z-zzzzzz')).status).toBe(404)
    expect((await call('/backups/download', 'get', user('user'), `run=${runId}`)).status).toBe(403)
  })

  it('emails the configured address and the extra recipients when a run fails @S-402', async () => {
    env = { ...env, BACKUP_ALERT_EMAIL: 'founder@example.com' }
    fake.state.failAll = true
    for (let i = 0; i < 3; i++) await call('/backups/run', 'post', user('super-admin'))
    fake.state.failAll = false
    expect(mails).toHaveLength(1)
    expect(mails[0]!.to.split(',').sort()).toEqual(['founder@example.com', 'ops@example.com'])
    expect(mails[0]!.subject).toMatch(/^Backup \d{8}T\d{6}Z-[a-z0-9]{6} failed$/)
  }, 60_000)
})
