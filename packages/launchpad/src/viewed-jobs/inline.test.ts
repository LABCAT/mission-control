import { afterEach, describe, expect, it, vi } from 'vitest'

import { RECENTLY_VIEWED_SCRIPT } from './inline'
import { entries, record, VIEWED_JOBS_ENTRIES_KEY, VIEWED_JOBS_KEY } from './index'

class MemoryStorage {
  data = new Map<string, string>()
  getItem = (key: string) => this.data.get(key) ?? null
  setItem = (key: string, value: string) => void this.data.set(key, value)
}

type Node = {
  attrs: Record<string, string>
  children: Node[]
  classes: Set<string>
  hidden?: boolean
  href?: string
  tag: string
  textContent: string
}

const node = (tag: string, attrs: Record<string, string> = {}): Node => ({ attrs, children: [], classes: new Set(), tag, textContent: '' })

/** A page with a hidden section, an empty list, and the given cards, and just enough DOM to run the script. */
const page = (options: { cards?: string[]; jobsJson?: string; limit?: string } = {}) => {
  const section = node('section', { 'data-limit': options.limit ?? '5' })
  section.hidden = true
  const list = node('ul')
  const json = options.jobsJson ? Object.assign(node('script'), { textContent: options.jobsJson }) : null
  const cards = (options.cards ?? []).map((id) => {
    const label = node('li')
    label.attrs['aria-hidden'] = 'true'
    return { card: node('li', { 'data-job-id': id }), label }
  })

  const withMethods = (target: Node) =>
    Object.assign(target, {
      appendChild: (child: Node) => void target.children.push(child),
      classList: { add: (name: string) => target.classes.add(name) },
      getAttribute: (name: string) => target.attrs[name] ?? null,
      removeAttribute: (name: string) => void delete target.attrs[name],
    })

  const document = {
    createElement: (tag: string) => withMethods(node(tag)),
    querySelector: (selector: string) => (selector === '[data-recently-viewed]' ? withMethods(section) : null),
    querySelectorAll: (selector: string) =>
      selector === '[data-job-id]'
        ? cards.map(({ card, label }) => Object.assign(withMethods(card), { querySelector: () => withMethods(label) }))
        : [],
  }
  Object.assign(section, {
    getAttribute: (name: string) => section.attrs[name] ?? null,
    querySelector: (selector: string) =>
      selector === '[data-recently-viewed-list]'
        ? withMethods(list)
        : selector === '[data-recently-viewed-jobs]'
          ? json
          : null,
  })

  return { cards, document, list, section }
}

const run = (storage: MemoryStorage | undefined, dom: ReturnType<typeof page>, origin = 'https://vanuatuwok.vu') => {
  vi.stubGlobal('localStorage', storage)
  const window = { requestIdleCallback: (task: () => void) => task() }
  new Function('document', 'window', 'location', 'localStorage', 'URL', RECENTLY_VIEWED_SCRIPT)(
    dom.document,
    window,
    { origin },
    storage,
    URL,
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('the inline recently viewed script @S-007', () => {
  it('is plain inline JavaScript with no import, so a container-rendered page needs no bundle', () => {
    expect(RECENTLY_VIEWED_SCRIPT).not.toMatch(/\bimport\b|\bexport\b/)
    expect(RECENTLY_VIEWED_SCRIPT).not.toContain('</script')
    expect(RECENTLY_VIEWED_SCRIPT).not.toContain('innerHTML')
    expect(RECENTLY_VIEWED_SCRIPT.length).toBeLessThan(2000)
  })

  it('lists what record() stored, newest first, and shows the section', () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    record('/jobs/head-chef', { title: 'Head Chef', url: '/jobs/head-chef' })
    record('/jobs/baker', { title: 'Baker', url: '/jobs/baker' })
    const dom = page()

    run(storage, dom)

    expect(dom.list.children.map((li) => li.children[0]?.textContent)).toEqual(['Baker', 'Head Chef'])
    expect(dom.list.children.map((li) => li.children[0]?.href)).toEqual(['/jobs/baker', '/jobs/head-chef'])
    expect(dom.section.hidden).toBe(false)
  })

  it('reveals the Viewed pill on a card whose job was opened, and only that card', () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    record('/jobs/baker')
    const dom = page({ cards: ['/jobs/baker', '/jobs/welder'] })

    run(storage, dom)

    expect(dom.cards[0]!.label.classes.has('lp-job__viewed--shown')).toBe(true)
    expect(dom.cards[0]!.label.attrs['aria-hidden']).toBeUndefined()
    expect(dom.cards[1]!.label.classes.has('lp-job__viewed--shown')).toBe(false)
    // A job with no stored title is counted as viewed but not listed, so the section stays hidden.
    expect(dom.section.hidden).toBe(true)
  })

  it('honours the limit and leaves the section hidden with no history, bad storage or no storage', () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    for (const id of ['a', 'b', 'c']) record(`/jobs/${id}`, { title: id, url: `/jobs/${id}` })

    const limited = page({ limit: '2' })
    run(storage, limited)
    expect(limited.list.children).toHaveLength(2)

    const empty = page()
    run(new MemoryStorage(), empty)
    expect(empty.section.hidden).toBe(true)

    const broken = new MemoryStorage()
    broken.setItem(VIEWED_JOBS_KEY, '[1,')
    const bad = page()
    expect(() => run(broken, bad)).not.toThrow()
    expect(bad.section.hidden).toBe(true)

    const none = page()
    expect(() => run(undefined, none)).not.toThrow()
    expect(none.section.hidden).toBe(true)
  })

  it('still shows the Viewed pill when the stored titles are corrupt, since the ids are separate', () => {
    const storage = new MemoryStorage()
    storage.setItem(VIEWED_JOBS_KEY, JSON.stringify(['/jobs/baker']))
    storage.setItem(VIEWED_JOBS_ENTRIES_KEY, '{"/jobs/baker":')
    const dom = page({ cards: ['/jobs/baker'] })

    run(storage, dom)

    expect(dom.cards[0]!.label.classes.has('lp-job__viewed--shown')).toBe(true)
    expect(dom.list.children).toHaveLength(0)
    expect(dom.section.hidden).toBe(true)
  })

  it('uses the jobs the page carries over what is stored', () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    record('1', { title: 'Old title', url: '/jobs/old' })
    const dom = page({ jobsJson: JSON.stringify([{ id: 1, title: 'Fresh title', url: '/jobs/fresh' }]) })

    run(storage, dom)

    expect(dom.list.children[0]?.children[0]?.textContent).toBe('Fresh title')
  })

  it('refuses the same links entries() refuses, so the two checks cannot drift', () => {
    const urls = [
      '/jobs/fine',
      '/jobs/fine?x=1#top',
      'javascript:alert(1)',
      'https://evil.example/',
      '//evil.example/',
      '/\t//evil.example/',
      '/\n/evil.example/',
      '/\r/evil.example/',
      '/ /evil.example',
      '/\\evil.example',
      '/\u0000/evil.example',
      '',
    ]
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('location', { origin: 'https://vanuatuwok.vu' })
    storage.setItem(VIEWED_JOBS_KEY, JSON.stringify(urls.map((_, index) => `id${index}`)))
    storage.setItem(
      VIEWED_JOBS_ENTRIES_KEY,
      JSON.stringify(Object.fromEntries(urls.map((url, index) => [`id${index}`, { title: `T${index}`, url }]))),
    )
    const dom = page({ limit: '50' })

    run(storage, dom)

    const listed = dom.list.children.map((li) => li.children[0]?.href)
    expect(listed).toEqual(['/jobs/fine', '/jobs/fine?x=1#top'])
    expect(entries().map((entry) => entry.url)).toEqual(listed)
  })

  it('writes the title as text, never as markup', () => {
    const storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    record('x', { title: '<img src=x onerror=alert(1)>', url: '/jobs/x' })
    const dom = page()

    run(storage, dom)

    expect(dom.list.children[0]?.children[0]?.textContent).toBe('<img src=x onerror=alert(1)>')
  })
})
