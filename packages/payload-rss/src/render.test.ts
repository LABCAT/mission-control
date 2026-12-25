import { describe, expect, it } from 'vitest'

import { renderFeed } from './render'
import { escapeXml } from './xml'

const channel = { description: 'Latest', link: 'https://a.example/', title: 'A & B' }

describe('escapeXml @S-407', () => {
  it('escapes the five XML special characters', () => {
    expect(escapeXml(`R&D <Lead> "x" 'y'`)).toBe('R&amp;D &lt;Lead&gt; &quot;x&quot; &apos;y&apos;')
  })

  it('does not escape twice and drops characters XML 1.0 forbids', () => {
    expect(escapeXml('a\u0000b\u000bc\ufffed')).toBe('abcd')
    expect(escapeXml('&amp;')).toBe('&amp;amp;')
    expect(escapeXml('tab\there\nok 😀')).toBe('tab\there\nok 😀')
    expect(escapeXml('lone\ud800surrogate')).toBe('lonesurrogate')
  })
})

describe('renderFeed @S-407', () => {
  it('writes a well-formed RSS 2.0 document with escaped text in every field', () => {
    const xml = renderFeed({
      channel: { ...channel, language: 'en', selfUrl: 'https://a.example/feed?x=1&y=2' },
      items: [
        {
          categories: ['Food & Drink', ' '],
          description: '</description><script>alert(1)</script>',
          link: 'https://a.example/jobs/chef?a=1&b=2',
          published: '2026-06-01T10:00:00Z',
          title: 'Chef <b>& "sous"</b>',
        },
      ],
    })

    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<rss version="2.0"/)
    expect(xml).toContain('<title>A &amp; B</title>')
    expect(xml).toContain('<title>Chef &lt;b&gt;&amp; &quot;sous&quot;&lt;/b&gt;</title>')
    expect(xml).toContain('<link>https://a.example/jobs/chef?a=1&amp;b=2</link>')
    expect(xml).toContain('<description>&lt;/description&gt;&lt;script&gt;alert(1)&lt;/script&gt;</description>')
    expect(xml).toContain('<category>Food &amp; Drink</category>')
    expect(xml).not.toContain('<category> </category>')
    expect(xml).toContain('<pubDate>Mon, 01 Jun 2026 10:00:00 GMT</pubDate>')
    expect(xml).toContain('<lastBuildDate>Mon, 01 Jun 2026 10:00:00 GMT</lastBuildDate>')
    expect(xml).toContain('<atom:link href="https://a.example/feed?x=1&amp;y=2" rel="self"')
    expect(xml).toContain('<guid isPermaLink="true">https://a.example/jobs/chef?a=1&amp;b=2</guid>')
    expect(xml).not.toContain('<script>')
  })

  it('declares host namespaces and skips element names that are not XML names', () => {
    const xml = renderFeed({
      channel,
      items: [
        {
          extra: [
            { name: 'job:salary', value: 'VUV 100 & up' },
            { name: 'bad name><x', value: 'nope' },
          ],
          link: 'https://a.example/1',
          title: 't',
        },
      ],
      namespaces: { job: 'https://a.example/ns?a=1&b=2', 'bad prefix"': 'x' },
    })

    expect(xml).toContain('xmlns:job="https://a.example/ns?a=1&amp;b=2"')
    expect(xml).toContain('<job:salary>VUV 100 &amp; up</job:salary>')
    expect(xml).not.toContain('nope')
    expect(xml).not.toContain('bad prefix')
  })

  it('ignores an unparseable date instead of writing "Invalid Date"', () => {
    const xml = renderFeed({ channel, items: [{ link: 'https://a.example/1', published: 'soon', title: 't' }] })
    expect(xml).not.toContain('Invalid Date')
    expect(xml).not.toContain('<pubDate>')
  })
})
