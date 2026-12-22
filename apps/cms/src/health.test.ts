import { describe, expect, it } from 'vitest'

import { healthResponse } from './health'

describe('CMS /health @S-243', () => {
  it('answers 200 and no-store when the database check passes', async () => {
    const response = await healthResponse({ database: async () => undefined })

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ checks: [{ name: 'database', ok: true }], status: 'ok' })
  })

  it('answers 503 and names the database when it fails', async () => {
    const response = await healthResponse({
      database: async () => {
        throw new Error('connection refused')
      },
    })

    expect(response.status).toBe(503)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-health-detail')).toBe('check "database" failed')
    expect(await response.json()).toMatchObject({
      checks: [{ name: 'database', ok: false }],
      failed: ['database'],
      status: 'degraded',
    })
  })

  it('names only the checks that failed', async () => {
    const response = await healthResponse({
      cache: async () => undefined,
      database: async () => {
        throw new Error('down')
      },
    })

    expect(((await response.json()) as { failed: string[] }).failed).toEqual(['database'])
  })
})
