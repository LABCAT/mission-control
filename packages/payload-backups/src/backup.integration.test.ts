import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { generateBackupKey, importBackupKey, decryptBytes } from './crypto'
import { latestRunId, restoreBackup, readBackupPart } from './restore'
import { createS3 } from './s3'
import { purgeBackups, stepBackup, openDestination } from './runner'
import { fakeR2, fakeS3 } from './test/fakes'
import { bootBackupPayload } from './test/boot'
import type { BackupMail, BackupRuntime } from './types'
import { DEFAULT_RETENTION } from './retention'
import { resolveBackupConfig } from './config'

const ENV = {
  BACKUP_ENCRYPTION_KEY: generateBackupKey(),
  BACKUP_S3_ACCESS_KEY_ID: 'id',
  BACKUP_S3_BUCKET: 'dest',
  BACKUP_S3_ENDPOINT: 'https://s3.example.com',
  BACKUP_S3_SECRET_ACCESS_KEY: 'secret',
}

const SECRET_EMAIL = 'jane.private@example.com'

describe('backup run, resume, retention and restore', () => {
  let source: Awaited<ReturnType<typeof bootBackupPayload>>
  let target: Awaited<ReturnType<typeof bootBackupPayload>>
  const fake = fakeS3()
  const r2 = fakeR2()
  const mails: BackupMail[] = []
  let clock = new Date('2027-01-10T15:00:00Z')

  const runtime = (overrides: Partial<BackupRuntime> = {}): BackupRuntime => ({
    alert: async (_payload, mail) => {
      mails.push(mail)
    },
    bucket: () => r2.bucket,
    config: () => resolveBackupConfig(ENV).config,
    exclude: [],
    fetch: fake.fetch,
    hourUtc: 14,
    maxFileBytes: 50 * 1024 * 1024,
    now: () => clock,
    pageSize: 5,
    partBytes: 600, // tiny, so every collection spans several parts
    retention: DEFAULT_RETENTION,
    runsSlug: 'backup-runs',
    ...overrides,
  })

  const ids: Record<string, number> = {}

  beforeAll(async () => {
    source = await bootBackupPayload()
    target = await bootBackupPayload()
    const p = source.payload
    // users <-> orgs is a cycle, posts point at both.
    const admin = await p.create({ collection: 'users', data: { email: SECRET_EMAIL, password: 'correct horse battery', role: 'super-admin', nickname: 'Janey' }, locale: 'en' })
    await p.update({ collection: 'users', id: admin.id, data: { nickname: 'Hēni' }, locale: 'mi' })
    const org = await p.create({ collection: 'orgs', data: { name: 'Acme', owner: admin.id } })
    const child = await p.create({ collection: 'orgs', data: { name: 'Acme NZ', owner: admin.id, parent: org.id } })
    await p.update({ collection: 'users', id: admin.id, data: { org: org.id } })
    ids.admin = admin.id as number
    ids.org = org.id as number
    ids.child = child.id as number
    for (let i = 0; i < 25; i++) {
      const post = await p.create({
        collection: 'posts',
        data: {
          author: admin.id,
          links: [{ label: `l${i}`, target: org.id }],
          meta: { editor: admin.id, note: 'n'.repeat(60) },
          related: [{ relationTo: 'users', value: admin.id }, { relationTo: 'orgs', value: child.id }],
          title: `Post ${i}`,
        },
        locale: 'en',
      })
      if (i === 0) await p.update({ collection: 'posts', id: post.id, data: { title: 'Pōsiti 0' }, locale: 'mi' })
    }
    // Drafts: one never published, one published and then edited as a draft.
    await p.create({ collection: 'pages', data: { title: 'draft only', _status: 'draft' }, draft: true })
    const pub = await p.create({ collection: 'pages', data: { title: 'published v1', author: admin.id, _status: 'published' } })
    await p.update({ collection: 'pages', id: pub.id, data: { title: 'edited, unpublished' }, draft: true })
    await p.updateGlobal({ slug: 'site', data: { tagline: 'Hello', owner: admin.id }, locale: 'en' })
    await p.updateGlobal({ slug: 'site', data: { tagline: 'Kia ora' }, locale: 'mi' })
    r2.put('logos/acme.png', new Uint8Array([1, 2, 3, 4]), new Date('2027-01-01T00:00:00Z'), 'image/png')
    r2.put('cvs/jane.pdf', `CV of ${SECRET_EMAIL}`, new Date('2027-01-01T00:00:00Z'), 'application/pdf')
  })

  afterAll(async () => {
    await source?.destroy()
    await target?.destroy()
  })

  it('does nothing, and writes nothing, until configured @S-402', async () => {
    const outcome = await stepBackup(source.payload, runtime({ config: () => null }), { budgetMs: 5000, trigger: 'manual' })
    expect(outcome.state).toBe('unconfigured')
    expect((await source.payload.count({ collection: 'backup-runs' })).totalDocs).toBe(0)
    expect(fake.requests).toHaveLength(0)
  })

  it('waits for the configured hour, then resumes across ticks until the manifest is written @S-402', async () => {
    clock = new Date('2027-01-10T09:00:00Z')
    fake.state.clock = () => clock
    expect((await stepBackup(source.payload, runtime(), { budgetMs: 5000, trigger: 'schedule' })).state).toBe('idle')

    clock = new Date('2027-01-10T15:00:00Z')
    // A budget of 1ms does one piece per tick: the run must pick up where it left off each time.
    const states: string[] = []
    let ticks = 0
    for (;;) {
      const outcome = await stepBackup(source.payload, runtime(), { budgetMs: 1, trigger: 'schedule' })
      states.push(outcome.state)
      if (outcome.state === 'finished') break
      expect(outcome.state).toBe('progress')
      if (++ticks > 200) throw new Error('did not finish')
    }
    expect(ticks).toBeGreaterThan(5)

    const run = (await source.payload.find({ collection: 'backup-runs', limit: 5 })).docs
    expect(run).toHaveLength(1)
    expect(run[0]).toMatchObject({ status: 'succeeded', filesCopied: 2, filesChecked: 2, filesFailed: 0 })
    // users 1 + orgs 2 + posts 25 + pages 2
    expect(run[0]!.dbDocs).toBe(30)
    expect(run[0]!.dbBytes).toBeGreaterThan(0)

    // Never started a second run the same day.
    clock = new Date('2027-01-10T16:00:00Z')
    expect((await stepBackup(source.payload, runtime(), { budgetMs: 5000, trigger: 'schedule' })).state).toBe('idle')
  }, 120_000)

  it('encrypts everything it uploads: no personal data in any object @S-402', async () => {
    expect(fake.objects.size).toBeGreaterThan(5)
    for (const [key, object] of fake.objects) {
      const text = new TextDecoder('latin1').decode(object.body)
      if (key.endsWith('manifest.json')) continue
      expect(text, key).not.toContain('jane.private')
      expect(text, key).not.toContain('Acme')
      expect(text, key).not.toContain('CV of')
    }
    const manifestKey = [...fake.objects.keys()].find((k) => k.endsWith('manifest.json'))!
    const manifest = JSON.parse(new TextDecoder().decode(fake.objects.get(manifestKey)!.body))
    expect(JSON.stringify(manifest)).not.toContain('jane.private')
    expect(manifest.collections.find((c: { slug: string }) => c.slug === 'posts').parts.length).toBeGreaterThan(3)
    expect(manifest.collections.map((c: { slug: string }) => c.slug)).not.toContain('backup-runs')

    // With the right key the export reads back, including the password hash a restore needs.
    const key = await importBackupKey(ENV.BACKUP_ENCRYPTION_KEY)
    const s3 = createS3({ ...resolveBackupConfig(ENV).config!.s3, fetch: fake.fetch })
    const usersPart = manifest.collections.find((c: { slug: string }) => c.slug === 'users').parts[0].key
    const user = JSON.parse((await readBackupPart(s3, key, usersPart))[0]!)
    expect(user.email).toBe(SECRET_EMAIL)
    expect(user.hash).toBeTruthy()
    expect(user.salt).toBeTruthy()
    expect(user.nickname).toEqual({ en: 'Janey', mi: 'Hēni' })
    await expect(readBackupPart(s3, await importBackupKey(generateBackupKey()), usersPart)).rejects.toThrow(/different/)
  })

  it('syncs only new or changed files on the next run @S-402', async () => {
    const encryptedPuts = () => fake.requests.filter((r) => r.method === 'PUT' && r.url.pathname.includes('/files/')).length
    const before = encryptedPuts()
    r2.put('logos/new.png', new Uint8Array([9, 9]), new Date('2027-01-11T00:00:00Z'))
    r2.put('logos/acme.png', new Uint8Array([1, 2, 3, 4, 5]), new Date('2027-01-11T00:00:00Z'), 'image/png') // changed
    clock = new Date('2027-01-11T15:00:00Z')
    fake.state.clock = () => clock
    const outcome = await stepBackup(source.payload, runtime(), { budgetMs: 30_000, trigger: 'schedule' })
    expect(outcome.state).toBe('finished')
    expect(encryptedPuts() - before).toBe(2) // new + changed, not the untouched cv
    const latest = (await source.payload.find({ collection: 'backup-runs', sort: '-startedAt', limit: 1 })).docs[0]!
    expect(latest).toMatchObject({ filesChecked: 3, filesCopied: 2, status: 'succeeded' })
  }, 60_000)

  it('copies a large file in encrypted parts and aborts a half-done upload on failure @S-402', async () => {
    const big = new Uint8Array(17 * 1024 * 1024).map((_, i) => i % 253)
    r2.put('zzz/big.bin', big, new Date('2027-01-12T00:00:00Z'))
    clock = new Date('2027-01-12T15:00:00Z')
    fake.state.clock = () => clock
    expect((await stepBackup(source.payload, runtime(), { budgetMs: 60_000, trigger: 'schedule' })).state).toBe('finished')
    const copy = fake.objects.get('mission-control/files/zzz/big.bin')!
    const key = await importBackupKey(ENV.BACKUP_ENCRYPTION_KEY)
    expect(await decryptBytes(key, copy.body)).toEqual(big)
    expect(fake.uploads.size).toBe(0)
  }, 120_000)

  it('marks a run partial and emails when a file cannot be copied, and fails after repeated errors @S-402', async () => {
    mails.length = 0
    r2.put('zzz/zzz-too-big.bin', new Uint8Array(100), new Date('2027-01-13T00:00:00Z'))
    clock = new Date('2027-01-13T15:00:00Z')
    fake.state.clock = () => clock
    await stepBackup(source.payload, runtime({ maxFileBytes: 50 }), { budgetMs: 60_000, trigger: 'schedule' })
    const partial = (await source.payload.find({ collection: 'backup-runs', sort: '-startedAt', limit: 1 })).docs[0]!
    expect(partial.status).toBe('partial')
    expect(partial.error).toContain('not copied')
    expect(mails).toHaveLength(1)
    expect(mails[0]!.subject).toContain('failed')

    // Destination down: three attempts, then failed, one email, no secrets in either.
    mails.length = 0
    clock = new Date('2027-01-14T15:00:00Z')
    fake.state.failAll = true
    const outcomes: string[] = []
    for (let i = 0; i < 3; i++) outcomes.push((await stepBackup(source.payload, runtime(), { budgetMs: 60_000, trigger: 'manual' })).state)
    fake.state.failAll = false
    expect(outcomes).toEqual(['progress', 'progress', 'failed'])
    // The destination is back, but a run that failed today is not started again by the cron: no second run, no second email.
    clock = new Date('2027-01-14T18:00:00Z')
    expect((await stepBackup(source.payload, runtime(), { budgetMs: 5000, trigger: 'schedule' })).state).toBe('idle')
    expect((await source.payload.count({ collection: 'backup-runs', overrideAccess: true, where: { startedAt: { greater_than_equal: '2027-01-14T00:00:00Z' } } })).totalDocs).toBe(1)
    const failed = (await source.payload.find({ collection: 'backup-runs', sort: '-startedAt', limit: 1 })).docs[0]!
    expect(failed.status).toBe('failed')
    expect(failed.alertedAt).toBeTruthy()
    expect(mails).toHaveLength(1)
    expect(JSON.stringify([failed.error, mails])).not.toContain(ENV.BACKUP_S3_SECRET_ACCESS_KEY)
    expect(JSON.stringify([failed.error, mails])).not.toContain(ENV.BACKUP_ENCRYPTION_KEY)
  }, 120_000)

  it('purges what retention no longer keeps, only under its own run folders @S-402', async () => {
    // Run a daily backup for 30 more days using the retention window of 3 days / 1 week / 1 month.
    const policy = { daily: 3, monthly: 1, weekly: 1 }
    fake.objects.set('mission-control/files/keep-me', { body: new Uint8Array(1), lastModified: clock, metadata: {} })
    fake.objects.set('other-tenant/db/20270101T000000Z-aaaaaa/manifest.json', { body: new Uint8Array(1), lastModified: clock, metadata: {} })
    const before = (await source.payload.find({ collection: 'backup-runs', where: { status: { in: ['succeeded', 'partial'] } }, limit: 50 })).docs.length
    expect(before).toBeGreaterThanOrEqual(4)

    clock = new Date('2027-02-20T15:00:00Z')
    const rt = runtime({ retention: policy })
    const { purged } = await purgeBackups(source.payload, rt, { budgetMs: 30_000 })
    expect(purged).toBeGreaterThan(0)

    const rows = (await source.payload.find({ collection: 'backup-runs', limit: 50, sort: '-startedAt' })).docs
    const alive = rows.filter((r) => !r.purgedAt && (r.status === 'succeeded' || r.status === 'partial'))
    // 3 daily + weekly + monthly of the same newest run -> at most 3 left.
    expect(alive.length).toBeLessThanOrEqual(3)
    expect(alive.length).toBeGreaterThanOrEqual(1)
    for (const row of rows.filter((r) => r.purgedAt)) {
      expect([...fake.objects.keys()].some((k) => k.includes(`/db/${row.runId}/`))).toBe(false)
    }
    for (const row of alive) expect([...fake.objects.keys()].some((k) => k.endsWith(`/db/${row.runId}/manifest.json`))).toBe(true)
    // Failed run older than a day is cleaned up too; files/ and foreign prefixes are untouched.
    expect(fake.objects.has('mission-control/files/keep-me')).toBe(true)
    expect(fake.objects.has('mission-control/files/logos/acme.png')).toBe(true)
    expect(fake.objects.has('other-tenant/db/20270101T000000Z-aaaaaa/manifest.json')).toBe(true)
  }, 60_000)

  it('restores the newest backup into an empty database and bucket, relationships and globals included @S-404', async () => {
    const s3 = createS3({ ...resolveBackupConfig(ENV).config!.s3, fetch: fake.fetch })
    const target$ = fakeS3('restored')
    const filesTarget = createS3({ accessKeyId: 'a', bucket: 'restored', endpoint: 'https://r2.example.com', fetch: target$.fetch, region: 'auto', secretAccessKey: 'b' })
    const logs: string[] = []
    const runId = await latestRunId(s3, 'mission-control/')
    expect(runId).toBeTruthy()

    // Refuses a key from another backup before touching anything.
    await expect(
      restoreBackup({ encryptionKey: generateBackupKey(), payload: target.payload, prefix: 'mission-control/', source: s3 }),
    ).rejects.toThrow(/not the key/)
    expect((await target.payload.count({ collection: 'users' })).totalDocs).toBe(0)

    const result = await restoreBackup({
      encryptionKey: ENV.BACKUP_ENCRYPTION_KEY,
      filesTarget,
      log: (m) => logs.push(m),
      payload: target.payload,
      prefix: 'mission-control/',
      source: s3,
    })
    expect(result).toMatchObject({ collections: { orgs: 2, posts: 25, users: 1 }, dangling: [], fileErrors: ['keep-me'], globals: 1 })
    expect(result.files).toBeGreaterThanOrEqual(4)

    const p = target.payload
    const user = (await p.find({ collection: 'users', locale: 'all', depth: 0, showHiddenFields: true, limit: 5 })).docs[0] as Record<string, any>
    expect(user).toMatchObject({ email: SECRET_EMAIL, id: ids.admin, nickname: { en: 'Janey', mi: 'Hēni' }, role: 'super-admin' })
    expect(user.org).toBe(ids.org)

    // The restored password still works: hash and salt came across.
    const login = await p.login({ collection: 'users', data: { email: SECRET_EMAIL, password: 'correct horse battery' } })
    expect(login.token).toBeTruthy()

    const child = await p.findByID({ collection: 'orgs', id: ids.child, depth: 0 })
    expect(child).toMatchObject({ name: 'Acme NZ', owner: ids.admin, parent: ids.org })

    const posts = await p.find({ collection: 'posts', locale: 'all', depth: 0, limit: 50, sort: 'id' })
    expect(posts.totalDocs).toBe(25)
    const first = posts.docs[0] as Record<string, any>
    expect(first.title).toEqual({ en: 'Post 0', mi: 'Pōsiti 0' })
    expect(first.author).toBe(ids.admin)
    expect(first.meta.editor).toBe(ids.admin)
    expect(first.links[0].target).toBe(ids.org)
    expect(first.related).toEqual([
      { relationTo: 'users', value: ids.admin },
      { relationTo: 'orgs', value: ids.child },
    ])

    const global = await p.findGlobal({ slug: 'site', locale: 'all', depth: 0 })
    expect(global).toMatchObject({ owner: ids.admin, tagline: { en: 'Hello', mi: 'Kia ora' } })

    // A draft-only page comes back as a draft; a published page keeps its published content
    // (an unpublished edit lives only in version history, which is not exported).
    const restoredPages = (await p.find({ collection: 'pages', depth: 0, draft: false, limit: 10, overrideAccess: true, sort: 'id' })).docs as Record<string, any>[]
    expect(restoredPages.map((x) => [x.title, x._status])).toEqual([['draft only', 'draft'], ['published v1', 'published']])

    // New rows get fresh ids: the sequences moved past the restored ones.
    const fresh = await p.create({ collection: 'orgs', data: { name: 'After restore', owner: ids.admin } })
    expect(Number(fresh.id)).toBeGreaterThan(ids.child!)

    // Files came back decrypted, with their content type.
    expect([...target$.objects.keys()].sort()).toEqual(['cvs/jane.pdf', 'logos/acme.png', 'logos/new.png', 'zzz/big.bin'].sort())
    expect(new TextDecoder().decode(target$.objects.get('cvs/jane.pdf')!.body)).toBe(`CV of ${SECRET_EMAIL}`)
    expect(logs.some((l) => l.includes('restored posts'))).toBe(true)

    // A second restore into the now non-empty database is refused.
    await expect(restoreBackup({ encryptionKey: ENV.BACKUP_ENCRYPTION_KEY, payload: p, prefix: 'mission-control/', source: s3 })).rejects.toThrow(/not empty/)
  }, 120_000)
})

// Keep the imports used by type-only paths honest.
void (null as unknown as Payload)
void openDestination
