import { describe, expect, it } from 'vitest'

import {
  checkOgSmoke,
  OG_SMOKE_HEIGHT,
  OG_SMOKE_PATHS,
  OG_SMOKE_WIDTH,
  pngSize,
  type OgSmokeResponse,
} from './og-smoke'

/** A PNG signature and IHDR header carrying the given dimensions. */
const png = (width = OG_SMOKE_WIDTH, height = OG_SMOKE_HEIGHT): Uint8Array => {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  new DataView(bytes.buffer).setUint32(8, 13)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  new DataView(bytes.buffer).setUint32(16, width)
  new DataView(bytes.buffer).setUint32(20, height)
  return bytes
}

const response = (overrides: Partial<OgSmokeResponse> = {}): OgSmokeResponse => ({
  bytes: png(),
  contentType: 'image/png',
  status: 200,
  ...overrides,
})

const responses = (overrides: Record<string, OgSmokeResponse> = {}) =>
  Object.fromEntries(OG_SMOKE_PATHS.map((path) => [path, overrides[path] ?? response()]))

describe('share image smoke @S-250', () => {
  it('requests the home, job and organisation share images @S-250', () => {
    expect([...OG_SMOKE_PATHS]).toEqual([
      '/og/home.png',
      '/og/jobs/head-chef.png',
      '/og/organisations/harbour-hotel.png',
    ])
  })

  it('passes when all three answer 200 image/png at 1200x630 @S-250', () => {
    const report = checkOgSmoke(responses())

    expect(report.failures).toEqual([])
    expect(report.lines).toHaveLength(3)
    for (const line of report.lines) expect(line).toContain('200 image/png 1200x630')
  })

  it('reports a 404, a wrong content type, wrong dimensions and a non-PNG body @S-250', () => {
    const report = checkOgSmoke(
      responses({
        '/og/home.png': response({ status: 404 }),
        '/og/jobs/head-chef.png': response({ bytes: png(1200, 600) }),
        '/og/organisations/harbour-hotel.png': response({
          bytes: new TextEncoder().encode('<html>'),
          contentType: 'text/html',
        }),
      }),
    )

    expect(report.failures).toEqual([
      '/og/home.png: expected HTTP 200, got 404',
      '/og/jobs/head-chef.png: expected 1200x630, got 1200x600',
      '/og/organisations/harbour-hotel.png: expected content-type image/png, got text/html',
      '/og/organisations/harbour-hotel.png: response is not a PNG',
    ])
  })

  it('reads dimensions from the PNG IHDR and rejects non-PNG bytes @S-250', () => {
    expect(pngSize(png(1200, 630))).toEqual({ height: 630, width: 1200 })
    expect(pngSize(new TextEncoder().encode('not a png'))).toBeNull()
    expect(pngSize(new Uint8Array(0))).toBeNull()
  })
})
