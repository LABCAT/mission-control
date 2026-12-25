# @mission-control/payload-rss

Generic RSS 2.0 feeds for Payload collections (PJ-122). It knows nothing about jobs or tenants, so
it can move to its own repository: the host supplies the query, the item mapping, the channel and
the path.

```ts
// Payload endpoint, mounted under the API route
rssPlugin({
  feeds: [
    {
      collection: 'posts',
      path: '/feeds/news.xml',
      where: (req) => ({ _status: { equals: 'published' }, tenant: { equals: tenantOf(req) } }),
      channel: (req) => ({ title: 'News', description: 'Latest posts', link: '/' }),
      mapItem: (post) => ({ title: post.title, link: `/news/${post.slug}`, published: post.publishedAt }),
      origin: (req) => originOf(req), // every link is made absolute on this origin
    },
  ],
})
```

```ts
// Or framework-free (Request in, Response out), as an Astro route does:
const handler = createFeedHandler({ channel, find, mapItem, origin })
return handler(request, context)
```

- **Escaping.** Every value goes through `escapeXml`; control characters XML 1.0 forbids are dropped.
  Item text is plain text, never markup.
- **Origin.** A relative link becomes absolute on `origin`. An item whose link is on another host
  (or `javascript:`, or `//host`) is dropped.
- **Tenants.** The package has none: the host puts its tenant condition in `where`/`find`. The
  plugin queries with `overrideAccess: false`, so collection access rules apply too.
- **Limit and headers.** 20 items by default, never more than 100. `Cache-Control` is the host's
  (default `public, max-age=300`), plus an `ETag` and `304` on `If-None-Match`. `GET` and `HEAD` only.
- A failing query is not caught: an error must not become an empty feed.
