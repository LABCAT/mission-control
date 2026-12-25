/**
 * Streaming AES-256-GCM for backups (Web Crypto, so it runs in Workers and Node alike).
 *
 * Format: `MCB1` | chunk size (u32) | 8 byte random nonce prefix | 4 byte key fingerprint, then
 * every plaintext chunk sealed on its own (chunk size bytes, the last one shorter). The IV of a
 * chunk is the nonce prefix plus its counter. The header and a "last chunk" flag are the
 * additional data of every chunk, so reordering, truncating or splicing chunks fails to open.
 * Nothing needs more than one chunk in memory.
 */

const MAGIC = [0x4d, 0x43, 0x42, 0x31]
export const CHUNK_SIZE = 64 * 1024
export const HEADER_LENGTH = 20
const TAG_LENGTH = 16

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  if (a.length === 0) return b
  const out = new Uint8Array(a.length + b.length)
  out.set(a, 0)
  out.set(b, a.length)
  return out
}

export const base64ToBytes = (value: string): Uint8Array => {
  const binary = atob(value.trim())
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

export const bytesToHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')

export type BackupKey = { fingerprint: Uint8Array; key: CryptoKey }

/** A new random key, base64: the value of BACKUP_ENCRYPTION_KEY. */
export const generateBackupKey = (): string => bytesToBase64(crypto.getRandomValues(new Uint8Array(32)))

/** Reads the base64 key (32 bytes). The message never contains the key. */
export const importBackupKey = async (base64: string): Promise<BackupKey> => {
  let raw: Uint8Array
  try {
    raw = base64ToBytes(base64)
  } catch {
    throw new Error('BACKUP_ENCRYPTION_KEY is not valid base64.')
  }
  if (raw.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY must be 32 random bytes, base64 encoded (openssl rand -base64 32).')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw as BufferSource))
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])

  return { fingerprint: digest.slice(0, 4), key }
}

const iv = (prefix: Uint8Array, counter: number): Uint8Array => {
  const out = new Uint8Array(12)
  out.set(prefix, 0)
  new DataView(out.buffer).setUint32(8, counter)

  return out
}

const aad = (header: Uint8Array, last: boolean): Uint8Array => concat(header, new Uint8Array([last ? 1 : 0]))

/** Size in bytes of `plainLength` bytes after encryption (so a PUT can state its length). */
export const encryptedSize = (plainLength: number, chunkSize = CHUNK_SIZE): number =>
  HEADER_LENGTH + plainLength + TAG_LENGTH * Math.max(1, Math.ceil(plainLength / chunkSize))

export const encryptTransform = ({ fingerprint, key }: BackupKey): TransformStream<Uint8Array, Uint8Array> => {
  const header = new Uint8Array(HEADER_LENGTH)
  header.set(MAGIC, 0)
  new DataView(header.buffer).setUint32(4, CHUNK_SIZE)
  crypto.getRandomValues(header.subarray(8, 16))
  header.set(fingerprint, 16)
  const prefix = header.slice(8, 16)
  let counter = 0
  let buffer: Uint8Array = new Uint8Array(0)

  const seal = async (chunk: Uint8Array, last: boolean) =>
    new Uint8Array(
      await crypto.subtle.encrypt(
        { additionalData: aad(header, last) as BufferSource, iv: iv(prefix, counter++) as BufferSource, name: 'AES-GCM', tagLength: 128 },
        key,
        chunk as BufferSource,
      ),
    )

  return new TransformStream<Uint8Array, Uint8Array>({
    start(controller) {
      controller.enqueue(header)
    },
    async transform(piece, controller) {
      buffer = concat(buffer, piece)
      // Keep at least one byte back: the final chunk has to be sealed as the last one.
      while (buffer.length > CHUNK_SIZE) {
        controller.enqueue(await seal(buffer.subarray(0, CHUNK_SIZE), false))
        buffer = buffer.slice(CHUNK_SIZE)
      }
    },
    async flush(controller) {
      controller.enqueue(await seal(buffer, true))
    },
  })
}

export const decryptTransform = ({ fingerprint, key }: BackupKey): TransformStream<Uint8Array, Uint8Array> => {
  let header: Uint8Array | null = null
  let prefix = new Uint8Array(0)
  let sealedSize = 0
  let counter = 0
  let buffer: Uint8Array = new Uint8Array(0)

  const open = async (chunk: Uint8Array, last: boolean) => {
    try {
      return new Uint8Array(
        await crypto.subtle.decrypt(
          { additionalData: aad(header!, last) as BufferSource, iv: iv(prefix, counter++) as BufferSource, name: 'AES-GCM', tagLength: 128 },
          key,
          chunk as BufferSource,
        ),
      )
    } catch {
      throw new Error('Backup file is corrupt or was encrypted with a different key.')
    }
  }

  return new TransformStream<Uint8Array, Uint8Array>({
    async transform(piece, controller) {
      buffer = concat(buffer, piece)
      if (!header) {
        if (buffer.length < HEADER_LENGTH) return
        header = buffer.slice(0, HEADER_LENGTH)
        buffer = buffer.slice(HEADER_LENGTH)
        if (!MAGIC.every((byte, i) => header![i] === byte)) throw new Error('Not a backup file (bad header).')
        if (!fingerprint.every((byte, i) => header![16 + i] === byte)) {
          throw new Error('This backup was encrypted with a different BACKUP_ENCRYPTION_KEY.')
        }
        prefix = header.slice(8, 16)
        sealedSize = new DataView(header.buffer, header.byteOffset).getUint32(4) + TAG_LENGTH
      }
      while (buffer.length > sealedSize) {
        controller.enqueue(await open(buffer.subarray(0, sealedSize), false))
        buffer = buffer.slice(sealedSize)
      }
    },
    async flush(controller) {
      if (!header || buffer.length < TAG_LENGTH) throw new Error('Backup file is truncated.')
      controller.enqueue(await open(buffer, true))
    },
  })
}

const through = async (bytes: Uint8Array, transform: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(transform)).arrayBuffer())

export const encryptBytes = (key: BackupKey, bytes: Uint8Array) => through(bytes, encryptTransform(key))
export const decryptBytes = (key: BackupKey, bytes: Uint8Array) => through(bytes, decryptTransform(key))

export const gzipBytes = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())

export const gunzipBytes = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
