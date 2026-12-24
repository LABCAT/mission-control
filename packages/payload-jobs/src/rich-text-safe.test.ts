import { describe, expect, it } from 'vitest'

import { isSafeLinkUrl, sanitiseRichText } from './rich-text-safe'

const text = (value: string) => ({ detail: 0, format: 0, mode: 'normal', style: '', text: value, type: 'text', version: 1 })
const link = (url: string, label: string, type = 'link') => ({ children: [text(label)], fields: { linkType: 'custom', newTab: false, url }, type, version: 3 })
const internal = (url: string, label: string, doc: unknown) => ({ children: [text(label)], fields: { doc, linkType: 'internal', newTab: false, url }, type: 'link', version: 3 })
const state = (...children: unknown[]) => ({ root: { children: [{ children, type: 'paragraph', version: 1 }], type: 'root', version: 1 } })

describe('sanitiseRichText', () => {
  it('unwraps links that are not http, https, mailto or site-relative @S-027', () => {
    const out = sanitiseRichText(
      state(link('javascript:alert(1)', 'a'), link(' JaVa\tscript:alert(1)', 'b'), link('data:text/html,x', 'c'), link('//evil.example', 'd'), link('vbscript:x', 'e', 'autolink'), link('/\\evil.example', 'f'), internal('javascript:alert(1)', 'g', { relationTo: 'pages', value: 1 }), internal('', 'h', null)),
    )
    expect(JSON.stringify(out)).not.toMatch(/javascript|script:|data:|evil|"link"|autolink/i)
    expect(out.root.children[0]?.children.map((node) => (node as { text?: string }).text)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  })

  it('keeps safe links, other nodes and non-states untouched @S-027', () => {
    const safe = state(text('hi'), link('https://example.com/a?b=1', 'x'), link('mailto:a@b.co', 'y'), link('/jobs', 'z'), { ...internal('', 'p', { relationTo: 'pages', value: 1 }), fields: { doc: { relationTo: 'pages', value: 1 }, linkType: 'internal', newTab: false } })
    expect(sanitiseRichText(safe)).toEqual(safe)
    expect(sanitiseRichText('plain')).toBe('plain')
    expect(sanitiseRichText(null)).toBeNull()
  })

  it('judges link targets @S-027', () => {
    expect(isSafeLinkUrl('http://a.vu')).toBe(true)
    expect(isSafeLinkUrl('javascript:1')).toBe(false)
    expect(isSafeLinkUrl('/\\evil.example')).toBe(false)
    expect(isSafeLinkUrl('/ok/path')).toBe(true)
    expect(isSafeLinkUrl('https://a.vu/\u0001')).toBe(false)
    expect(isSafeLinkUrl(undefined)).toBe(false)
  })
})
