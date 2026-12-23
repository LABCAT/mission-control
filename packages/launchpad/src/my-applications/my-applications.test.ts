import { describe, expect, it, vi } from 'vitest'

import { applicationRows, listMyApplications } from './index'

const client = (fetchSpy: unknown) => ({ cmsUrl: 'https://cms.example/', fetch: fetchSpy as typeof fetch, siteKey: 'sk_test' })

describe('my applications client @S-394', () => {
  it('sends the site key and token, and follows every page', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ docs: [{ id: 1 }], totalPages: 2 }))
      .mockResolvedValueOnce(Response.json({ docs: [{ id: 2 }], totalPages: 2 }))
    const result = await listMyApplications(client(spy), 'tok')

    expect(result).toEqual({ ok: true, value: [{ id: 1 }, { id: 2 }] })
    const [url, init] = spy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/applications/mine?page=1')
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-site-key': 'sk_test' })
  })

  it('returns an error, never a partial list, when a page fails or the CMS is down', async () => {
    const pages = [Response.json({ docs: [{ id: 1 }], totalPages: 3 }), Response.json({}, { status: 500 })]
    expect(await listMyApplications(client(vi.fn(async () => pages.shift())), 'tok')).toEqual({ ok: false, status: 500 })
    expect(await listMyApplications(client(vi.fn(async () => { throw new Error('down') })), 'tok')).toEqual({ ok: false, status: 502 })
  })

  it('marks applications to closed jobs and keeps a missing job listed', () => {
    const now = new Date('2026-12-22T00:00:00Z')
    const rows = applicationRows(
      [
        { id: 1, createdAt: '2026-12-01', job: { slug: 'cook', status: 'published', title: 'Cook' } },
        { id: 2, job: { slug: 'old', status: 'expired', title: 'Old' } },
        { id: 3, job: null },
      ],
      now,
    )

    expect(rows.map((row) => [row.title, row.closed, row.href])).toEqual([
      ['Cook', false, '/jobs/cook'],
      ['Old', true, '/jobs/old'],
      ['Job no longer available', true, null],
    ])
  })

  it('says whether the job is still open, from the CMS status or the job itself @S-394', () => {
    const rows = applicationRows([
      { id: 1, job: { slug: 'a', status: 'published', title: 'A' }, status: 'open' },
      { id: 2, job: { slug: 'b', status: 'expired', title: 'B' } },
      { id: 3, job: null, status: 'unavailable' },
    ])

    expect(rows.map((row) => row.statusLabel)).toEqual([
      'Sent. The job is still open',
      'Sent. The job has closed',
      'Sent. The job was removed',
    ])
  })
})
