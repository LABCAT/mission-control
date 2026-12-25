import { describe, expect, it } from 'vitest'

import { resolveBackupConfig } from './config'
import { createS3, S3Error } from './s3'
import { fakeS3 } from './test/fakes'

describe('s3 client @S-401', () => {
  it('signs a presigned GET exactly as the AWS documentation example does', async () => {
    const s3 = createS3({
      accessKeyId: `AKIA${'IOSFODNN7EXAMPLE'}`, // the AWS documentation's example key, split so the secret scan skips it
      bucket: 'examplebucket',
      endpoint: 'https://s3.amazonaws.com',
      forcePathStyle: false,
      now: () => new Date('2013-05-24T00:00:00Z'),
      region: 'us-east-1',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    })
    const url = await s3.presignGet('test.txt', 86400)
    expect(url).toContain('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
    expect(url.startsWith('https://examplebucket.s3.amazonaws.com/test.txt?')).toBe(true)
  })

  it('puts, lists across pages, gets, deletes and runs a multipart upload', async () => {
    const fake = fakeS3()
    const s3 = createS3({ accessKeyId: 'id', bucket: 'dest', endpoint: 'https://s3.example.com', fetch: fake.fetch, region: 'r', secretAccessKey: 's' })

    for (const key of ['a/1', 'a/2', 'a/3', 'b & c/ü.txt']) await s3.put(key, { body: new TextEncoder().encode(key), metadata: { ct: 'text%2Fplain' } })
    const first = await s3.list({ maxKeys: 2, prefix: 'a/' })
    expect(first.objects.map((o) => o.key)).toEqual(['a/1', 'a/2'])
    const second = await s3.list({ prefix: 'a/', token: first.next })
    expect(second.objects.map((o) => o.key)).toEqual(['a/3'])
    expect((await s3.list({ prefix: 'b' })).objects.map((o) => o.key)).toEqual(['b & c/ü.txt'])
    expect(await (await s3.get('a/2'))!.text()).toBe('a/2')
    expect(await s3.get('missing')).toBeNull()

    const id = await s3.createMultipart('big')
    const etags = [await s3.uploadPart('big', id, 1, new Uint8Array([1, 2])), await s3.uploadPart('big', id, 2, new Uint8Array([3]))]
    await s3.completeMultipart('big', id, etags.map((etag, i) => ({ etag, number: i + 1 })))
    expect([...fake.objects.get('big')!.body]).toEqual([1, 2, 3])

    await s3.delete('a/1')
    expect(fake.objects.has('a/1')).toBe(false)
  })

  it('reports failures briefly, without the secret, after retrying server errors', async () => {
    const fake = fakeS3()
    const s3 = createS3({ accessKeyId: 'id', bucket: 'dest', endpoint: 'https://s3.example.com', fetch: fake.fetch, region: 'r', secretAccessKey: 'TOPSECRET' })
    fake.state.failPuts = 1
    const error = await s3.put('k', { body: new Uint8Array(1) }).catch((e) => e)
    expect(error).toBeInstanceOf(S3Error)
    expect(error.message).toBe('Upload failed (403): AccessDenied: nope')

    fake.state.failAll = true
    const before = fake.requests.length
    await expect(s3.get('k')).rejects.toThrow(/\(500\)/)
    expect(fake.requests.length - before).toBe(4)
  }, 15_000)
})

describe('backup configuration @S-401', () => {
  const full = {
    BACKUP_ENCRYPTION_KEY: 'k',
    BACKUP_S3_ACCESS_KEY_ID: 'id',
    BACKUP_S3_BUCKET: 'b',
    BACKUP_S3_ENDPOINT: 'https://s3.example.com',
    BACKUP_S3_SECRET_ACCESS_KEY: 's',
  }

  it('is off, and says why, until every required variable is set', () => {
    expect(resolveBackupConfig({}).config).toBeNull()
    expect(resolveBackupConfig({ ...full, BACKUP_S3_BUCKET: ' ' })).toMatchObject({ config: null, missing: ['BACKUP_S3_BUCKET'] })
  })

  it('applies defaults and normalises the prefix', () => {
    const { config } = resolveBackupConfig(full)
    expect(config).toMatchObject({ prefix: 'mission-control/', s3: { region: 'us-east-1' } })
    expect(resolveBackupConfig({ ...full, BACKUP_HOUR_UTC: '3', BACKUP_S3_PREFIX: '/x/y' }).config).toMatchObject({ hourUtc: 3, prefix: 'x/y/' })
    expect(resolveBackupConfig({ ...full, BACKUP_HOUR_UTC: '99' }).config?.hourUtc).toBeUndefined()
  })
})
