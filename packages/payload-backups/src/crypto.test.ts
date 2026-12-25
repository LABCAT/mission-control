import { describe, expect, it } from 'vitest'

import {
  CHUNK_SIZE,
  decryptBytes,
  encryptBytes,
  encryptedSize,
  generateBackupKey,
  gunzipBytes,
  gzipBytes,
  HEADER_LENGTH,
  importBackupKey,
} from './crypto'

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) % 251)

describe('backup encryption @S-401', () => {
  it('round trips empty, small, exact-chunk and multi-chunk data and predicts the size', async () => {
    const key = await importBackupKey(generateBackupKey())
    for (const n of [0, 1, 100, CHUNK_SIZE - 1, CHUNK_SIZE, CHUNK_SIZE + 1, CHUNK_SIZE * 3, CHUNK_SIZE * 3 + 17]) {
      const sealed = await encryptBytes(key, bytes(n))
      expect(sealed.length, `size for ${n}`).toBe(encryptedSize(n))
      expect(await decryptBytes(key, sealed)).toEqual(bytes(n))
    }
  })

  it('does not contain the plaintext and differs every time', async () => {
    const key = await importBackupKey(generateBackupKey())
    const plain = new TextEncoder().encode('jane.doe@example.com jane.doe@example.com')
    const a = await encryptBytes(key, plain)
    const b = await encryptBytes(key, plain)
    expect(new TextDecoder('latin1').decode(a)).not.toContain('jane.doe')
    expect(a).not.toEqual(b)
  })

  it('refuses a different key, a flipped byte, a dropped chunk and a truncated file', async () => {
    const key = await importBackupKey(generateBackupKey())
    const other = await importBackupKey(generateBackupKey())
    const sealed = await encryptBytes(key, bytes(CHUNK_SIZE * 3 + 5))

    await expect(decryptBytes(other, sealed)).rejects.toThrow(/different/)

    const flipped = sealed.slice()
    flipped[HEADER_LENGTH + 100]! ^= 1
    await expect(decryptBytes(key, flipped)).rejects.toThrow(/corrupt/)

    const sealedChunk = CHUNK_SIZE + 16
    const dropped = new Uint8Array([...sealed.slice(0, HEADER_LENGTH + sealedChunk), ...sealed.slice(HEADER_LENGTH + sealedChunk * 2)])
    await expect(decryptBytes(key, dropped)).rejects.toThrow(/corrupt/)

    // Cut exactly at a chunk boundary: the new last chunk was not sealed as the last one.
    await expect(decryptBytes(key, sealed.slice(0, HEADER_LENGTH + sealedChunk * 2))).rejects.toThrow(/corrupt/)
    await expect(decryptBytes(key, sealed.slice(0, 10))).rejects.toThrow()
  })

  it('rejects keys that are not 32 bytes without echoing them', async () => {
    const bad = btoa('short-secret-value')
    await expect(importBackupKey(bad)).rejects.toThrow(/32 random bytes/)
    await expect(importBackupKey(bad)).rejects.not.toThrow(/short-secret-value/)
  })

  it('gzips and gunzips', async () => {
    const text = new TextEncoder().encode('{"a":1}\n'.repeat(1000))
    const zipped = await gzipBytes(text)
    expect(zipped.length).toBeLessThan(text.length / 10)
    expect(await gunzipBytes(zipped)).toEqual(text)
  })
})
