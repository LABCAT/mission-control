import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { entries, has, list, record, VIEWED_JOBS_ENTRIES_KEY, VIEWED_JOBS_KEY, VIEWED_JOBS_LIMIT } from './index'

/** A minimal in-memory Storage, so the tests never depend on the Node version's globals. */
class MemoryStorage {
  private data = new Map<string, string>()

  clear(): void {
    this.data.clear()
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null
  }

  get length(): number {
    return this.data.size
  }

  removeItem(key: string): void {
    this.data.delete(key)
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
}

let storage: MemoryStorage

beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('viewed jobs', () => {
  it('records newest first and dedupes a job viewed twice', () => {
    record('a')
    record('b')
    record('a')

    expect(list()).toEqual(['a', 'b'])
    expect(has('a')).toBe(true)
    expect(has('c')).toBe(false)
  })

  it('keeps only the last 20 ids and honours a smaller limit', () => {
    for (let index = 0; index < VIEWED_JOBS_LIMIT + 5; index += 1) record(String(index))

    const all = list()
    expect(all).toHaveLength(VIEWED_JOBS_LIMIT)
    expect(all[0]).toBe(String(VIEWED_JOBS_LIMIT + 4))
    expect(all.at(-1)).toBe('5')

    expect(list(5)).toEqual(['24', '23', '22', '21', '20'])
    expect(list(0)).toEqual([])
    expect(list(-1)).toEqual([])
  })

  it('returns nothing when storage is unavailable, and never throws', () => {
    vi.stubGlobal('localStorage', undefined)

    expect(() => record('a')).not.toThrow()
    expect(list()).toEqual([])
    expect(has('a')).toBe(false)
  })

  it('swallows a storage implementation that throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    })

    expect(() => record('a')).not.toThrow()
    expect(list()).toEqual([])
    expect(has('a')).toBe(false)
  })

  it('ignores malformed stored data instead of breaking the page', () => {
    storage.setItem(VIEWED_JOBS_KEY, '{"not":"an array"}')
    expect(list()).toEqual([])

    storage.setItem(VIEWED_JOBS_KEY, '["a", 2, "", "b", "a"]')
    expect(list()).toEqual(['a', 'b'])
  })
})

describe('recently viewed entries @S-007', () => {
  const chef = { title: 'Head Chef', url: '/jobs/head-chef' }

  it('keeps the title and path of each viewed job in this browser, newest first', () => {
    record('/jobs/head-chef', chef)
    record('/jobs/baker', { title: 'Baker', url: '/jobs/baker' })

    expect(entries()).toEqual([
      { id: '/jobs/baker', title: 'Baker', url: '/jobs/baker' },
      { id: '/jobs/head-chef', ...chef },
    ])
    expect(entries(1)).toHaveLength(1)
  })

  it('counts a job with no title as viewed but does not list it', () => {
    record('7')

    expect(has('7')).toBe(true)
    expect(entries()).toEqual([])
  })

  it('drops the title of a job that has left the last 20', () => {
    for (let index = 0; index < VIEWED_JOBS_LIMIT + 3; index += 1) {
      record(String(index), { title: `Job ${index}`, url: `/jobs/${index}` })
    }

    const stored = JSON.parse(storage.getItem(VIEWED_JOBS_ENTRIES_KEY)!) as Record<string, unknown>
    expect(Object.keys(stored)).toHaveLength(VIEWED_JOBS_LIMIT)
    expect(stored['0']).toBeUndefined()
  })

  it('never lists an entry whose link is not a path on this site, whatever storage holds', () => {
    storage.setItem(VIEWED_JOBS_KEY, JSON.stringify(['a', 'b', 'c', 'd', 'e']))
    storage.setItem(
      VIEWED_JOBS_ENTRIES_KEY,
      JSON.stringify({
        a: { title: 'Script', url: 'javascript:alert(1)' },
        b: { title: 'Elsewhere', url: 'https://evil.example/' },
        c: { title: 'Protocol-relative', url: '//evil.example/' },
        d: { title: '', url: '/jobs/blank' },
        e: { title: 'Fine', url: '/jobs/fine' },
      }),
    )

    expect(entries()).toEqual([{ id: 'e', title: 'Fine', url: '/jobs/fine' }])
  })

  it('refuses a link a browser would resolve off-site once it strips tabs and newlines', () => {
    const tricks = ['/\t//evil.example/', '/\n/evil.example/', '/\r/evil.example/', '/ /evil.example', '/\\evil.example', '/\u0000/evil.example']
    storage.setItem(VIEWED_JOBS_KEY, JSON.stringify(tricks.map((_, index) => String(index))))
    storage.setItem(
      VIEWED_JOBS_ENTRIES_KEY,
      JSON.stringify(Object.fromEntries(tricks.map((url, index) => [String(index), { title: 'Trick', url }]))),
    )

    expect(entries()).toEqual([])
  })

  it('checks the resolved link against the page origin when there is one', () => {
    vi.stubGlobal('location', { origin: 'https://vanuatuwok.vu' })
    storage.setItem(VIEWED_JOBS_KEY, JSON.stringify(['a']))
    storage.setItem(VIEWED_JOBS_ENTRIES_KEY, JSON.stringify({ a: { title: 'Fine', url: '/jobs/fine?x=1' } }))

    expect(entries()).toEqual([{ id: 'a', title: 'Fine', url: '/jobs/fine?x=1' }])
  })

  it('survives malformed storage and does nothing when storage is unavailable', () => {
    storage.setItem(VIEWED_JOBS_ENTRIES_KEY, '[1,2')
    expect(entries()).toEqual([])
    expect(() => record('x', chef)).not.toThrow()

    vi.stubGlobal('localStorage', undefined)
    expect(() => record('y', chef)).not.toThrow()
    expect(entries()).toEqual([])
  })
})
