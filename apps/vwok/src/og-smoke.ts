/**
 * Assertions for the share-image smoke (PJ-105): the built Worker serves each generated card at
 * its `/og/…` path as a 1200x630 PNG. Kept pure so the check can be tested without a Worker;
 * `scripts/og-smoke.mjs` runs it against `astro preview`.
 */
export const OG_SMOKE_PATHS = [
  '/og/home.png',
  '/og/jobs/head-chef.png',
  '/og/organisations/harbour-hotel.png',
] as const

export const OG_SMOKE_WIDTH = 1200
export const OG_SMOKE_HEIGHT = 630

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export type PngSize = { height: number; width: number }

/** Width and height from a PNG's IHDR chunk, or `null` when the bytes are not a PNG. */
export const pngSize = (bytes: Uint8Array): PngSize | null => {
  if (bytes.length < 24) return null
  if (PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return null
  if (String.fromCharCode(...bytes.slice(12, 16)) !== 'IHDR') return null

  // Width and height are 4-byte big-endian values after the chunk type.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { height: view.getUint32(20), width: view.getUint32(16) }
}

export type OgSmokeResponse = {
  bytes: Uint8Array
  contentType: string
  status: number
}

export type OgSmokeReport = {
  failures: string[]
  lines: string[]
}

/** Check the three share-image responses; every failure names the path and what was wrong. */
export const checkOgSmoke = (responses: Record<string, OgSmokeResponse>): OgSmokeReport => {
  const failures: string[] = []
  const lines: string[] = []

  for (const path of OG_SMOKE_PATHS) {
    const response = responses[path]
    if (!response) {
      failures.push(`${path}: no response`)
      continue
    }

    const size = pngSize(response.bytes)
    lines.push(
      `${path}: ${response.status} ${response.contentType || 'no content-type'} ` +
        `${size ? `${size.width}x${size.height}` : 'not a PNG'} (${response.bytes.byteLength} bytes)`,
    )

    if (response.status !== 200) {
      failures.push(`${path}: expected HTTP 200, got ${response.status}`)
    }
    if (!/^image\/png(?:;|$)/i.test(response.contentType)) {
      failures.push(`${path}: expected content-type image/png, got ${response.contentType || 'none'}`)
    }
    if (!size) {
      failures.push(`${path}: response is not a PNG`)
    } else if (size.width !== OG_SMOKE_WIDTH || size.height !== OG_SMOKE_HEIGHT) {
      failures.push(
        `${path}: expected ${OG_SMOKE_WIDTH}x${OG_SMOKE_HEIGHT}, got ${size.width}x${size.height}`,
      )
    }
  }

  return { failures, lines }
}
