/**
 * Make an item's link absolute on the feed's own origin.
 *
 * A relative path is joined to `origin`. An absolute URL is kept only when it is http(s) on that
 * same origin; anything else (another host, `javascript:`, a protocol-relative `//host`) returns
 * `null`, so a feed for one site can never carry a link that sends a reader elsewhere.
 */
export const absoluteOnOrigin = (target: string, origin: string): null | string => {
  try {
    const base = new URL(origin)
    if (base.protocol !== 'https:' && base.protocol !== 'http:') return null
    const url = new URL(target, base)
    return url.origin === base.origin && /^https?:$/.test(url.protocol) ? url.href : null
  } catch {
    return null
  }
}
