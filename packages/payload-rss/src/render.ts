import { escapeXml } from './xml'

export type FeedChannel = {
  /** The channel's own description. */
  description: string
  /** Language tag such as `en`. Optional. */
  language?: string
  /** The page the feed is about, absolute. */
  link: string
  title: string
  /** Absolute URL the feed itself is served at; written as `atom:link rel="self"`. */
  selfUrl?: string
}

export type FeedItem = {
  /** Author line, `email (Name)` per RSS. Optional. */
  author?: string
  categories?: readonly string[]
  /** Plain text. It is escaped, so markup in it is shown as text, never parsed. */
  description?: string
  /** Stable identity. Defaults to `link`. */
  guid?: string
  /** Absolute URL of the item. */
  link: string
  published?: Date | string
  title: string
  /**
   * Extra child elements for a host's own namespace or fields, e.g. `{ name: 'job:salary', value: 'VUV 100,000' }`.
   * The name must be a plain XML name; the value is escaped.
   */
  extra?: readonly { name: string; value: string }[]
}

export type RenderFeedOptions = {
  channel: FeedChannel
  items: readonly FeedItem[]
  /** Date of the newest change. Defaults to the newest item date, else `now`. */
  lastBuildDate?: Date
  /** Extra namespaces declared on `<rss>`, e.g. `{ job: 'https://example.com/ns' }`. */
  namespaces?: Readonly<Record<string, string>>
}

const XML_NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/

const element = (name: string, value: string): string => `<${name}>${escapeXml(value)}</${name}>`

/** RFC 822 date in UTC, as RSS 2.0 wants. `undefined` for a value that is not a date. */
export const rfc822 = (value: Date | string | undefined): string | undefined => {
  if (value === undefined) return undefined
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toUTCString()
}

const itemXml = (item: FeedItem): string => {
  const pubDate = rfc822(item.published)
  const lines = [
    element('title', item.title),
    element('link', item.link),
    `<guid isPermaLink="${item.guid === undefined ? 'true' : 'false'}">${escapeXml(item.guid ?? item.link)}</guid>`,
    ...(pubDate ? [element('pubDate', pubDate)] : []),
    ...(item.author ? [element('author', item.author)] : []),
    ...(item.categories ?? []).filter((category) => category.trim() !== '').map((c) => element('category', c)),
    ...(item.description ? [element('description', item.description)] : []),
    ...(item.extra ?? []).filter(({ name }) => XML_NAME.test(name)).map(({ name, value }) => element(name, value)),
  ]
  return `<item>${lines.join('')}</item>`
}

/** An RSS 2.0 document. Pure: no clock, no network, no escaping left to the caller. */
export const renderFeed = ({ channel, items, lastBuildDate, namespaces = {} }: RenderFeedOptions): string => {
  const times = items
    .map((item) => (item.published === undefined ? Number.NaN : new Date(item.published).getTime()))
    .filter((time) => !Number.isNaN(time))
  const built = rfc822(lastBuildDate ?? (times.length > 0 ? new Date(Math.max(...times)) : new Date()))!

  const declared = Object.entries(namespaces)
    .filter(([prefix]) => /^[A-Za-z_][\w.-]*$/.test(prefix) && prefix !== 'atom')
    .map(([prefix, uri]) => ` xmlns:${prefix}="${escapeXml(uri)}"`)
    .join('')

  const head = [
    element('title', channel.title),
    element('link', channel.link),
    element('description', channel.description),
    ...(channel.language ? [element('language', channel.language)] : []),
    element('lastBuildDate', built),
    ...(channel.selfUrl
      ? [`<atom:link href="${escapeXml(channel.selfUrl)}" rel="self" type="application/rss+xml"/>`]
      : []),
  ]

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"${declared}>` +
    `<channel>${head.join('')}${items.map(itemXml).join('')}</channel></rss>\n`
  )
}
