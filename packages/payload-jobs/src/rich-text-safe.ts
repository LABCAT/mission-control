/**
 * Stored rich text is cleaned on save (S-027). The employer form already builds its Lexical state
 * from a small markup, but the admin editor and the API accept any state, and the public page
 * renders what is stored. So a link that is not http, https, mailto or a site-relative path is
 * unwrapped to its plain text before it is written; nothing else about the state changes. Text is
 * escaped by the HTML converter, so this only has to deal with link targets.
 */

type LexicalNode = { children?: unknown; fields?: unknown; type?: unknown }

const SAFE_URL = /^(?:https?:\/\/[^\s]+|mailto:[^\s]+|\/(?!\/)[^\s]*|#[^\s]*)$/i

/** True when a link target can be stored: no scripts, data URLs or other schemes, no stray whitespace. */
export const isSafeLinkUrl = (url: unknown): boolean =>
  typeof url === 'string' &&
  SAFE_URL.test(url.trim()) &&
  // No control characters, and no backslash: browsers read `/\host` as `//host`.
  [...url].every((char) => char.charCodeAt(0) > 0x1f && char.charCodeAt(0) !== 0x7f && char !== '\\')

const isLink = (node: LexicalNode): boolean => node.type === 'link' || node.type === 'autolink'

const clean = (nodes: unknown[]): unknown[] =>
  nodes.flatMap((node) => {
    if (!node || typeof node !== 'object') return [node]
    const entry = node as LexicalNode
    const children = Array.isArray(entry.children) ? clean(entry.children) : entry.children
    const next = Array.isArray(entry.children) ? { ...entry, children } : entry

    if (!isLink(entry)) return [next]
    const fields = (entry.fields ?? {}) as { doc?: unknown; linkType?: unknown; url?: unknown }
    const hasUrl = typeof fields.url === 'string' && fields.url.trim() !== ''
    // Any URL a link carries must be safe, whatever its `linkType` says. An internal link with no
    // URL points at a document and is kept only when it has one.
    const keep = hasUrl ? isSafeLinkUrl(fields.url) : fields.linkType === 'internal' && Boolean(fields.doc)

    return keep ? [next] : Array.isArray(children) ? children : []
  })

/** The Lexical state with every unsafe link replaced by its text. Anything that is not a state passes through. */
export const sanitiseRichText = <T>(value: T): T => {
  const root = (value as { root?: { children?: unknown } } | null | undefined)?.root
  if (!root || typeof root !== 'object' || !Array.isArray(root.children)) return value

  return { ...(value as object), root: { ...root, children: clean(root.children) } } as T
}
