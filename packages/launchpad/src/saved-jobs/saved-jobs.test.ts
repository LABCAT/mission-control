import { describe, expect, it, vi } from 'vitest'

import { listSavedJobs, parseId, removeSavedJob, saveJob, savedJobRows, type SavedJobsClient } from './index'

const fakeFetch = (status: number, body: unknown = {}) =>
  vi.fn(async (..._args: unknown[]) => Response.json(body, { status }))

const clientWith = (fetchSpy: ReturnType<typeof fakeFetch>): SavedJobsClient => ({
  cmsUrl: 'https://cms.example/',
  fetch: fetchSpy as unknown as typeof fetch,
  siteKey: 'sk_test',
})

describe('saved jobs client @S-053', () => {
  it('sends the site key and the seeker token, and never a tenant or user of its own', async () => {
    const spy = fakeFetch(200, { docs: [] })
    await listSavedJobs(clientWith(spy), 'tok')

    const [url, init] = spy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/saved-jobs/?page=1')
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-site-key': 'sk_test' })
    expect(String(init.body ?? '')).not.toMatch(/tenant|user/)
  })

  it('follows every page of the list', async () => {
    const spy = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ docs: [{ id: 1 }], totalPages: 2 }))
      .mockResolvedValueOnce(Response.json({ docs: [{ id: 2 }], totalPages: 2 }))
    const result = await listSavedJobs(clientWith(spy), 'tok')

    expect(result).toEqual({ ok: true, value: [{ id: 1 }, { id: 2 }] })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('does not stop at an arbitrary page, and fails rather than return a partial list', async () => {
    let page = 0
    const long = vi.fn(async () => Response.json({ docs: [{ id: (page += 1) }], totalPages: 120 }))
    const all = await listSavedJobs(clientWith(long), 'tok')
    expect(all.ok && all.value.length).toBe(120)

    const calls = [Response.json({ docs: [{ id: 1 }], totalPages: 3 }), Response.json({}, { status: 500 })]
    const broken = vi.fn(async () => calls.shift() as Response)
    expect(await listSavedJobs(clientWith(broken), 'tok')).toEqual({ ok: false, status: 500 })
  })

  it('saves by job id only', async () => {
    const spy = fakeFetch(201, { id: 9, saved: true })
    const result = await saveJob(clientWith(spy), 'tok', 7)

    expect(result).toEqual({ ok: true, value: { id: 9 } })
    expect(JSON.parse(String((spy.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({ jobId: 7 })
  })

  it('reports the CMS status when it refuses, and 502 when it cannot be reached', async () => {
    expect(await saveJob(clientWith(fakeFetch(404)), 'tok', 7)).toEqual({ ok: false, status: 404 })
    expect(await removeSavedJob(clientWith(fakeFetch(401)), 'tok', 3)).toEqual({ ok: false, status: 401 })

    const down = vi.fn(async () => {
      throw new Error('boom')
    })
    expect(await listSavedJobs(clientWith(down as never), 'tok')).toEqual({ ok: false, status: 502 })
  })

  it('encodes the id in the remove path', async () => {
    const spy = fakeFetch(200, { saved: false })
    await removeSavedJob(clientWith(spy), 'tok', '3/../x')

    expect((spy.mock.calls[0] as [string])[0]).toBe('https://cms.example/api/saved-jobs/3%2F..%2Fx')
  })

  it('accepts only plain ids', () => {
    expect(parseId('42')).toBe('42')
    expect(parseId('a-b_c')).toBe('a-b_c')
    expect(parseId('../etc')).toBeNull()
    expect(parseId('')).toBeNull()
    expect(parseId(null)).toBeNull()
  })
})

describe('saved jobs rows @S-053', () => {
  const now = new Date('2026-12-22T00:00:00Z')

  it('marks closed jobs and keeps them in the list', () => {
    const rows = savedJobRows(
      [
        { id: 1, job: { expiresAt: '2027-01-01T00:00:00Z', id: 7, slug: 'cook', status: 'published', title: 'Cook' } },
        { id: 2, job: { expiresAt: '2026-12-01T00:00:00Z', id: 8, slug: 'old', status: 'published', title: 'Old' } },
        { id: 3, job: { id: 9, slug: 'gone', status: 'expired', title: 'Gone' } },
      ],
      now,
    )

    expect(rows.map((row) => [row.title, row.expired])).toEqual([
      ['Cook', false],
      ['Old', true],
      ['Gone', true],
    ])
    expect(rows[0]?.href).toBe('/jobs/cook')
  })

  it('keeps a job the seeker can no longer read as a closed row they can remove', () => {
    const [row] = savedJobRows([{ id: 4, job: 77 }], now)

    expect(row).toMatchObject({ expired: true, href: null, id: 4, jobId: 77, title: 'Job no longer available' })
  })
})
