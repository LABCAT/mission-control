/**
 * The job description as the employer's form edits it (S-027). The form is a plain text box so
 * it works with JavaScript off; what makes it rich is a small, documented markup the CMS turns
 * into Lexical JSON (the same state the Payload admin editor writes) and back:
 *
 * - a blank line starts a new paragraph; a single line break stays a line break;
 * - `## Heading` and `### Smaller heading`;
 * - `- item` or `* item` for a bulleted list, `1. item` for a numbered one;
 * - `**bold**`, `*italic*` and `[text](https://example.com)` (only http, https and mailto links);
 * - a backslash makes the next character literal (`\*`).
 *
 * Pure, so it is tested without a database. Text always stays text: nothing typed here becomes
 * markup in the Lexical state except through the rules above, and links are limited to the three
 * schemes, so a description cannot carry a `javascript:` link onto the public page.
 */

type Node = { children?: Node[]; fields?: unknown; listType?: unknown; tag?: unknown; text?: unknown; type?: unknown }

const BOLD = 1
const ITALIC = 2

const SAFE_LINK = /^(?:https?:\/\/[^\s]+|mailto:[^\s]+)$/i

const text = (value: string, format = 0): Record<string, unknown> => ({
  detail: 0,
  format,
  mode: 'normal',
  style: '',
  text: value,
  type: 'text',
  version: 1,
})

const block = (type: string, children: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  children,
  direction: 'ltr',
  format: '',
  indent: 0,
  type,
  version: 1,
  ...extra,
})

// ---------------------------------------------------------------------------------------------
// Markup -> Lexical

const INLINE = /\\([\\*[\]()#\-.\d_])|\[([^\]\n]+)\]\(([^\s)]+)\)|\*\*([^*\n]+)\*\*|\*([^*\s][^*\n]*?)\*/g

/** Inline markup of one line: bold, italic, links and escapes. Anything unmatched is plain text. */
const inline = (line: string): unknown[] => {
  const nodes: unknown[] = []
  let plain = ''
  let last = 0
  const flush = () => {
    if (plain) nodes.push(text(plain))
    plain = ''
  }

  for (const match of line.matchAll(INLINE)) {
    plain += line.slice(last, match.index)
    last = match.index + match[0].length
    const [, escaped, label, url, bold, italic] = match

    if (escaped !== undefined) plain += escaped
    else if (label !== undefined && url !== undefined) {
      if (SAFE_LINK.test(url)) {
        flush()
        nodes.push({
          children: [text(label)],
          direction: 'ltr',
          fields: { linkType: 'custom', newTab: false, url },
          format: '',
          indent: 0,
          type: 'link',
          version: 3,
        })
      } else plain += match[0]
    } else if (bold !== undefined) {
      flush()
      nodes.push(text(bold, BOLD))
    } else if (italic !== undefined) {
      flush()
      nodes.push(text(italic, ITALIC))
    }
  }
  plain += line.slice(last)
  flush()

  return nodes
}

const HEADING = /^(#{2,3}) (.+)$/
const BULLET = /^[-*] (.+)$/
const NUMBERED = /^\d+\. (.+)$/

/** Paragraphs are separated by a blank line; a single line break stays a line break. */
export const textToDescription = (source: string): Record<string, unknown> => {
  const children: unknown[] = []
  let paragraph: string[] = []
  let list: { items: string[]; type: 'bullet' | 'number' } | null = null

  const endParagraph = () => {
    if (paragraph.length === 0) return
    children.push(
      block(
        'paragraph',
        paragraph.flatMap((line, index) => [...(index > 0 ? [{ type: 'linebreak', version: 1 }] : []), ...inline(line)]),
        { textFormat: 0 },
      ),
    )
    paragraph = []
  }
  const endList = () => {
    if (!list) return
    const { items, type } = list
    children.push(
      block(
        'list',
        items.map((item, index) => block('listitem', inline(item), { value: index + 1 })),
        { listType: type, start: 1, tag: type === 'bullet' ? 'ul' : 'ol' },
      ),
    )
    list = null
  }

  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim()
    const heading = HEADING.exec(line)
    const bullet = BULLET.exec(line)
    const numbered = NUMBERED.exec(line)

    if (line === '') {
      endParagraph()
      endList()
    } else if (heading) {
      endParagraph()
      endList()
      children.push(block('heading', inline(heading[2]!.trim()), { tag: heading[1]!.length === 2 ? 'h2' : 'h3' }))
    } else if (bullet || numbered) {
      endParagraph()
      const type = bullet ? 'bullet' : 'number'
      if (list && list.type !== type) endList()
      list ??= { items: [], type }
      list.items.push((bullet ?? numbered)![1]!.trim())
    } else {
      endList()
      paragraph.push(line)
    }
  }
  endParagraph()
  endList()

  return { root: block('root', children) }
}

// ---------------------------------------------------------------------------------------------
// Lexical -> markup

const escapeText = (value: string): string => value.replace(/[\\*[]/g, (char) => `\\${char}`)

/** A line that would read as a heading or list item when typed back in is escaped at its start. */
const escapeLineStart = (line: string): string => (/^(?:#{2,3} |[-*] |\d+\. )/.test(line) ? `\\${line}` : line)

/**
 * The description as the form shows it. `plain` is false when it holds anything the markup above
 * cannot keep (other headings, underline, code, images, tables, nested lists): the form then
 * leaves the saved description as it is unless the person types a new one, so editing the title
 * never flattens a description a site manager formatted in the admin editor.
 */
export const descriptionToText = (description: unknown): { plain: boolean; text: string } => {
  if (typeof description === 'string') return { plain: true, text: description }

  const root = (description as null | { root?: Node })?.root
  if (!root || !Array.isArray(root.children)) return { plain: true, text: '' }

  let plain = true

  const inlineOf = (nodes: Node[] | undefined): string[] => {
    const lines: string[] = ['']
    const walk = (list: Node[] | undefined) => {
      for (const child of Array.isArray(list) ? list : []) {
        if (child.type === 'linebreak') lines.push('')
        else if (child.type === 'text' && typeof child.text === 'string') {
          const format = Number((child as { format?: unknown }).format ?? 0) || 0
          if (format !== 0 && format !== BOLD && format !== ITALIC) plain = false
          const escaped = escapeText(child.text)
          lines[lines.length - 1] += !escaped.trim() ? escaped : format === BOLD ? `**${escaped}**` : format === ITALIC ? `*${escaped}*` : escaped
        } else if (child.type === 'link') {
          const { linkType, newTab, url } = (child.fields ?? {}) as { linkType?: unknown; newTab?: unknown; url?: unknown }
          const label = (Array.isArray(child.children) ? child.children : [])
            .map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : (plain = false, '')))
            .join('')
          if ((linkType !== undefined && linkType !== 'custom') || newTab === true || typeof url !== 'string' || !SAFE_LINK.test(url) || /[\]\n]/.test(label) || !label) {
            plain = false
            lines[lines.length - 1] += escapeText(label)
          } else lines[lines.length - 1] += `[${escapeText(label)}](${url})`
        } else plain = false
      }
    }
    walk(nodes)

    return lines
  }

  const blocks = root.children.flatMap((node): string[] => {
    if (node.type === 'paragraph') return [inlineOf(node.children).map(escapeLineStart).join('\n')]
    if (node.type === 'heading' && (node.tag === 'h2' || node.tag === 'h3')) {
      return [`${node.tag === 'h2' ? '##' : '###'} ${inlineOf(node.children).join(' ')}`]
    }
    if (node.type === 'list' && (node.listType === 'bullet' || node.listType === 'number')) {
      return [
        (Array.isArray(node.children) ? node.children : [])
          .map((item, index) => {
            if (item.type !== 'listitem') plain = false
            const line = inlineOf(item.children).join(' ')

            return `${node.listType === 'bullet' ? '-' : `${index + 1}.`} ${line}`
          })
          .join('\n'),
      ]
    }

    plain = false

    return [inlineOf(node.children).join('\n')]
  })

  return { plain, text: blocks.filter((entry) => entry.trim() !== '').join('\n\n') }
}
