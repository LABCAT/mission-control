/**
 * XML text for a feed. Every value a host supplies goes through `escapeXml`; nothing is written as
 * markup, so a title like `R&D <Lead>` or a stray control character cannot break the document.
 */

/** Characters XML 1.0 forbids: C0 controls except tab, LF and CR, lone surrogates, U+FFFE/FFFF. */
const INVALID_XML_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

const ENTITIES: Record<string, string> = {
  '"': '&quot;',
  '&': '&amp;',
  "'": '&apos;',
  '<': '&lt;',
  '>': '&gt;',
}

/** Escape text for an element body or an attribute value, dropping characters XML cannot carry. */
export const escapeXml = (value: string): string =>
  value.replace(INVALID_XML_CHARS, '').replace(/["&'<>]/g, (char) => ENTITIES[char]!)
