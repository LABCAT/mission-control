import { renderFeed, type FeedChannel, type FeedItem } from './render'
import { absoluteOnOrigin } from './urls'

/** The default and the hard cap on items. The old site's feeds held 20; a feed is a "latest" list. */
export const DEFAULT_FEED_LIMIT = 20
export const MAX_FEED_LIMIT = 100

/** Browsers and readers may hold a feed this long unless the host says otherwise. */
export const DEFAULT_FEED_CACHE_CONTROL = 'public, max-age=300'

export type FeedDefinition<Doc, Context> = {
  /** `Cache-Control` the response carries. Default `public, max-age=300`. */
  cacheControl?: string | ((context: Context) => string)
  /** The channel for this request. `selfUrl` is filled in when the host leaves it out. */
  channel: (context: Context) => FeedChannel | Promise<FeedChannel>
  /** The documents, newest first, already filtered by the host. Receives the item limit to apply. */
  find: (context: Context, limit: number) => Doc[] | Promise<Doc[]>
  /** Items per feed. Default 20, never more than 100. */
  limit?: number
  /** One document to one item; `null` leaves it out (an unpublished or incomplete one). */
  mapItem: (doc: Doc, context: Context) => FeedItem | null | Promise<FeedItem | null>
  /**
   * The origin every link must live on, e.g. `https://vanuatuwok.vu`. Relative item links are made
   * absolute on it and an item pointing elsewhere is dropped.
   */
  origin: (context: Context) => string
  /** Extra namespaces declared on `<rss>` for the host's `extra` elements. */
  namespaces?: Readonly<Record<string, string>>
}

export const clampLimit = (limit: number | undefined): number =>
  Number.isFinite(limit) && limit! >= 1 ? Math.min(Math.floor(limit!), MAX_FEED_LIMIT) : DEFAULT_FEED_LIMIT

const sha256Hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

const textResponse = (status: number, body: string): Response =>
  new Response(body, {
    headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' },
    status,
  })

/**
 * Build the feed response for one request: query, map, render, headers. It is framework-free
 * (`Request` in, `Response` out), so a Payload endpoint and an Astro route share it.
 *
 * `GET` and `HEAD` only. The body carries an `ETag`, so a reader that sends `If-None-Match` gets a
 * `304`. A failing `find` is not caught: the host decides what a broken backend looks like, and an
 * error must never be cached as an empty feed.
 */
export const createFeedHandler =
  <Doc, Context>(definition: FeedDefinition<Doc, Context>) =>
  async (request: Request, context: Context): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const response = textResponse(405, 'Method not allowed')
      response.headers.set('allow', 'GET, HEAD')
      return response
    }

    const origin = definition.origin(context)
    const limit = clampLimit(definition.limit)
    const [channel, docs] = await Promise.all([definition.channel(context), definition.find(context, limit)])

    const items: FeedItem[] = []
    for (const doc of docs) {
      if (items.length >= limit) break
      const item = await definition.mapItem(doc, context)
      if (!item) continue
      const link = absoluteOnOrigin(item.link, origin)
      if (!link) continue
      // A guid that is a URL must also stay on the origin; an opaque id is kept as given.
      items.push({ ...item, link, ...(item.guid && /^https?:\/\//i.test(item.guid) ? { guid: link } : {}) })
    }

    const channelLink = absoluteOnOrigin(channel.link, origin)
    if (!channelLink) return textResponse(500, 'Feed channel link is not on the feed origin')
    const selfUrl = channel.selfUrl ?? new URL(request.url).href.split('?')[0]
    const body = renderFeed({
      channel: { ...channel, link: channelLink, selfUrl },
      items,
      ...(definition.namespaces ? { namespaces: definition.namespaces } : {}),
    })

    const etag = `"${(await sha256Hex(body)).slice(0, 32)}"`
    const headers = new Headers({
      'cache-control':
        typeof definition.cacheControl === 'function'
          ? definition.cacheControl(context)
          : (definition.cacheControl ?? DEFAULT_FEED_CACHE_CONTROL),
      'content-type': 'application/rss+xml; charset=utf-8',
      etag,
      'x-content-type-options': 'nosniff',
    })

    if (request.headers.get('if-none-match')?.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag)) {
      headers.delete('content-type')
      return new Response(null, { headers, status: 304 })
    }
    return new Response(request.method === 'HEAD' ? null : body, { headers, status: 200 })
  }
