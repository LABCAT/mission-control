import { encryptBytes, encryptedSize, encryptTransform, type BackupKey } from './crypto'
import type { S3Client, S3Object } from './s3'
import type { R2Like } from './types'

export const FILE_PAGE = 200
const SMALL_FILE = 8 * 1024 * 1024
const PART_SIZE = 8 * 1024 * 1024

const concat = (pieces: Uint8Array[], length: number) => {
  const out = new Uint8Array(length)
  let offset = 0
  for (const piece of pieces) {
    out.set(piece, offset)
    offset += piece.length
  }

  return out
}

export type SourceFile = { key: string; size: number; uploaded: Date }

/** A file needs copying when the encrypted copy is missing, the wrong size or older than the source. */
export const needsCopy = (source: SourceFile, copy: S3Object | undefined): boolean =>
  !copy || copy.size !== encryptedSize(source.size) || copy.lastModified.getTime() < source.uploaded.getTime()

/** The destination copies for one page of source keys (`after` exclusive, `last` inclusive). */
export const destinationIndex = async (
  s3: S3Client,
  filesPrefix: string,
  after: null | string,
  last: string,
): Promise<Map<string, S3Object>> => {
  const index = new Map<string, S3Object>()
  let token: string | undefined

  for (;;) {
    const page = await s3.list({ prefix: filesPrefix, startAfter: `${filesPrefix}${after ?? ''}`, token })
    for (const object of page.objects) index.set(object.key.slice(filesPrefix.length), object)
    const tail = page.objects[page.objects.length - 1]
    if (!page.next || (tail && tail.key.slice(filesPrefix.length) >= last)) return index
    token = page.next
  }
}

/** Encrypts one R2 object to `files/<key>`. Big ones go up in parts, one part in memory at a time. */
export const copyFile = async (
  bucket: R2Like,
  s3: S3Client,
  key: BackupKey,
  filesPrefix: string,
  file: SourceFile,
  onMultipart: (inflight: { key: string; uploadId: string } | undefined) => Promise<void>,
): Promise<boolean> => {
  const object = await bucket.get(file.key)
  if (!object) return false // deleted since the listing
  const target = `${filesPrefix}${file.key}`
  const metadata = { ct: encodeURIComponent(object.httpMetadata?.contentType ?? 'application/octet-stream') }

  if (file.size <= SMALL_FILE) {
    await s3.put(target, { body: await encryptBytes(key, new Uint8Array(await object.arrayBuffer())), metadata })

    return true
  }

  const uploadId = await s3.createMultipart(target, { metadata })
  await onMultipart({ key: target, uploadId })
  try {
    const parts: { etag: string; number: number }[] = []
    let pieces: Uint8Array[] = []
    let length = 0
    const flush = async () => {
      const number = parts.length + 1
      parts.push({ etag: await s3.uploadPart(target, uploadId, number, concat(pieces, length)), number })
      pieces = []
      length = 0
    }
    const reader = object.body.pipeThrough(encryptTransform(key)).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      pieces.push(value)
      length += value.length
      if (length >= PART_SIZE) await flush()
    }
    if (length > 0 || parts.length === 0) await flush()
    await s3.completeMultipart(target, uploadId, parts)
  } catch (error) {
    await s3.abortMultipart(target, uploadId).catch(() => undefined)
    throw error
  } finally {
    await onMultipart(undefined)
  }

  return true
}
