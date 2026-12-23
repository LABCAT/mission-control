import { describe, expect, it } from 'vitest'

import { descriptionToSearchText, jobSearchText } from './job-search-text'

const doc = (...blocks: unknown[]) => ({ root: { type: 'root', children: blocks } })
const p = (...runs: unknown[]) => ({ type: 'paragraph', children: runs })
const t = (text: string) => ({ type: 'text', text })

const run = (data: Record<string, unknown>) =>
  jobSearchText({ data } as unknown as Parameters<typeof jobSearchText>[0]) as unknown as Record<string, unknown>

describe('descriptionToSearchText @S-013', () => {
  it('joins formatted runs of a word, separates blocks, and collapses whitespace', () => {
    expect(descriptionToSearchText(doc(p(t('fo'), t('o'), t('bar')), p(t('  two\n  words '))))).toBe('foobar two words')
  })

  it('keeps the order of text on both sides of a link, and ignores a link node\'s own fields', () => {
    const link = { type: 'link', fields: { text: 'NO' }, children: [t('B')] }
    expect(descriptionToSearchText(doc(p(t('A'), link, t('C'), { type: 'linebreak' }, t('D')), p(t('E'))))).toBe('ABC D E')
  })

  it('reads text nested in lists and links', () => {
    const list = { type: 'list', children: [{ type: 'listitem', children: [t('Item '), { type: 'link', children: [t('here')] }] }] }
    expect(descriptionToSearchText(doc(list))).toBe('Item here')
  })

  it('is empty for nothing, and passes a plain-text description through', () => {
    expect(descriptionToSearchText(null)).toBe('')
    expect(descriptionToSearchText({})).toBe('')
    expect(descriptionToSearchText('  plain   text ')).toBe('plain text')
  })
})

describe('jobSearchText @S-013', () => {
  it('writes the text next to the description, and replaces whatever the client sent', () => {
    expect(run({ description: doc(p(t('Hello'))), descriptionText: 'forged' }).descriptionText).toBe('Hello')
  })

  it('handles every locale when the description is a locale map', () => {
    const out = run({ description: { en: doc(p(t('Hello'))), fr: doc(p(t('Bonjour'))) } })
    expect(out.descriptionText).toEqual({ en: 'Hello', fr: 'Bonjour' })
  })

  it('leaves the text alone when the description is not written, and drops a forged one', () => {
    expect(run({ title: 'x' })).toEqual({ title: 'x' })
    expect(run({ descriptionText: 'forged', title: 'x' })).toEqual({ title: 'x' })
  })
})
