import type { Config, Endpoint, PayloadRequest, Sort, TypedLocale, Where } from 'payload'

import { createFeedHandler, type FeedDefinition } from './handler'

/**
 * One feed served by Payload. The host decides everything that is specific to its data: `where`
 * (so a multi-tenant host adds its tenant condition there), `mapItem`, `channel` and `path`.
 */
export type RssFeedOptions<Doc = Record<string, unknown>> = Pick<
  FeedDefinition<Doc, PayloadRequest>,
  'cacheControl' | 'channel' | 'limit' | 'mapItem' | 'namespaces' | 'origin'
> & {
  collection: string
  /** Relationship depth to populate for `mapItem`. Default 1. */
  depth?: number
  /** Skip the collection's access rules. Default false: the feed shows only what the request may read. */
  overrideAccess?: boolean
  /** Endpoint path, e.g. `/feeds/news.xml`, mounted under the API route. */
  path: `/${string}`
  /** Default `-createdAt`. */
  sort?: Sort
  /** The query for this request. Payload's `where` syntax. */
  where: (req: PayloadRequest) => Where | Promise<Where>
}

export type RssPluginOptions = {
  /** Turn the feeds off without removing the plugin from the config. Default true. */
  enabled?: boolean
  feeds: readonly RssFeedOptions<any>[]
}

/** The Payload endpoint for one feed. Exported so a host can mount it by hand. */
export const rssEndpoint = <Doc>(feed: RssFeedOptions<Doc>): Endpoint => {
  const handler = createFeedHandler<Doc, PayloadRequest>({
    cacheControl: feed.cacheControl,
    channel: feed.channel,
    find: async (req, limit) =>
      (
        await req.payload.find({
          collection: feed.collection as never,
          depth: feed.depth ?? 1,
          limit,
          locale: req.locale as TypedLocale | undefined,
          overrideAccess: feed.overrideAccess ?? false,
          pagination: false,
          req,
          sort: feed.sort ?? '-createdAt',
          where: await feed.where(req),
        })
      ).docs as Doc[],
    limit: feed.limit,
    mapItem: feed.mapItem,
    namespaces: feed.namespaces,
    origin: feed.origin,
  })

  return { handler: (req) => handler(req as unknown as Request, req), method: 'get', path: feed.path }
}

/** Adds one `GET` endpoint per feed. Nothing else in the config changes. */
export const rssPlugin =
  (options: RssPluginOptions): ((config: Config) => Config) =>
  (config: Config): Config => {
    if (options.enabled === false) return config
    const taken = new Set((config.endpoints ?? []).map((endpoint) => `${endpoint.method}:${endpoint.path}`))
    const added = options.feeds.map((feed) => rssEndpoint(feed))
    for (const endpoint of added) {
      if (taken.has(`${endpoint.method}:${endpoint.path}`)) {
        throw new Error(`payload-rss: ${endpoint.path} is already an endpoint`)
      }
    }
    return { ...config, endpoints: [...(config.endpoints ?? []), ...added] }
  }
