import type { R2Like } from '../types'

type Stored = { body: Uint8Array; lastModified: Date; metadata: Record<string, string> }

const xml = (body: string, status = 200) => new Response(body, { headers: { 'content-type': 'application/xml' }, status })
const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** An in-memory S3 with path-style URLs. `fetch` is what the client under test calls. */
export const fakeS3 = (bucket = 'dest') => {
  const objects = new Map<string, Stored>()
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>()
  const requests: { method: string; url: URL }[] = []
  const state = { clock: () => new Date(), failPuts: 0, failAll: false, seq: 0 }

  const fetchImpl = (async (input: URL | string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    const method = init?.method ?? 'GET'
    requests.push({ method, url })
    const headers = new Headers(init?.headers)
    if (!headers.get('authorization')?.startsWith('AWS4-HMAC-SHA256 Credential=')) return xml('<Error><Code>AccessDenied</Code></Error>', 403)
    if (state.failAll) return xml('<Error><Code>InternalError</Code><Message>boom</Message></Error>', 500)
    const key = decodeURIComponent(url.pathname.split('/').slice(2).join('/'))
    const body = init?.body ? new Uint8Array(init.body as Uint8Array) : new Uint8Array(0)

    if (method === 'GET' && !key) {
      const prefix = url.searchParams.get('prefix') ?? ''
      const after = url.searchParams.get('continuation-token') ?? url.searchParams.get('start-after') ?? ''
      const max = Number(url.searchParams.get('max-keys') ?? 1000)
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix) && k > after).sort()
      const page = keys.slice(0, max)
      const truncated = keys.length > max

      return xml(
        `<ListBucketResult><IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextContinuationToken>${esc(page[page.length - 1]!)}</NextContinuationToken>` : ''}${page
          .map((k) => `<Contents><Key>${esc(k)}</Key><LastModified>${objects.get(k)!.lastModified.toISOString()}</LastModified><ETag>"x"</ETag><Size>${objects.get(k)!.body.length}</Size></Contents>`)
          .join('')}</ListBucketResult>`,
      )
    }
    if (method === 'POST' && url.searchParams.has('uploads')) {
      const id = `up${++state.seq}`
      uploads.set(id, { key, parts: new Map() })

      return xml(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`)
    }
    if (method === 'PUT' && url.searchParams.has('uploadId')) {
      uploads.get(url.searchParams.get('uploadId')!)!.parts.set(Number(url.searchParams.get('partNumber')), body)

      return new Response(null, { headers: { etag: `"p${url.searchParams.get('partNumber')}"` }, status: 200 })
    }
    if (method === 'POST' && url.searchParams.has('uploadId')) {
      const upload = uploads.get(url.searchParams.get('uploadId')!)!
      const ordered = [...upload.parts.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])
      const all = new Uint8Array(ordered.reduce((n, p) => n + p.length, 0))
      let offset = 0
      for (const part of ordered) {
        all.set(part, offset)
        offset += part.length
      }
      const metadata: Record<string, string> = {}
      objects.set(upload.key, { body: all, lastModified: state.clock(), metadata })
      uploads.delete(url.searchParams.get('uploadId')!)

      return xml('<CompleteMultipartUploadResult></CompleteMultipartUploadResult>')
    }
    if (method === 'DELETE' && url.searchParams.has('uploadId')) {
      uploads.delete(url.searchParams.get('uploadId')!)

      return new Response(null, { status: 204 })
    }
    if (method === 'PUT') {
      if (state.failPuts > 0) {
        state.failPuts -= 1

        return xml('<Error><Code>AccessDenied</Code><Message>nope</Message></Error>', 403)
      }
      const metadata: Record<string, string> = {}
      headers.forEach((value, name) => {
        if (name.startsWith('x-amz-meta-')) metadata[name.slice('x-amz-meta-'.length)] = value
      })
      objects.set(key, { body, lastModified: state.clock(), metadata })

      return new Response(null, { status: 200 })
    }
    if (method === 'GET') {
      const object = objects.get(key)
      if (!object) return xml('<Error><Code>NoSuchKey</Code></Error>', 404)
      const out = new Headers()
      for (const [k, v] of Object.entries(object.metadata)) out.set(`x-amz-meta-${k}`, v)

      return new Response(object.body as BodyInit, { headers: out })
    }
    if (method === 'DELETE') {
      objects.delete(key)

      return new Response(null, { status: 204 })
    }

    return xml('<Error><Code>NotImplemented</Code></Error>', 501)
  }) as typeof fetch

  return { bucket, fetch: fetchImpl, objects, requests, state, uploads }
}

/** An in-memory R2 bucket. */
export const fakeR2 = () => {
  const files = new Map<string, { body: Uint8Array; contentType: string; uploaded: Date }>()
  const bucket: R2Like = {
    async get(key, options) {
      const file = files.get(key)
      if (!file) return null
      const data = options?.range ? file.body.slice(options.range.offset, options.range.offset + options.range.length) : file.body

      return {
        arrayBuffer: async () => data.slice().buffer as ArrayBuffer,
        body: new Blob([data as BlobPart]).stream() as ReadableStream<Uint8Array>,
        httpMetadata: { contentType: file.contentType },
        size: data.length,
      }
    },
    // Models the real binding: R2ListOptions is { limit, prefix, cursor, ... }; any other option is ignored,
    // and the cursor is opaque.
    async list(options = {}) {
      const { cursor, limit = 1000, prefix = '' } = options as { cursor?: string; limit?: number; prefix?: string }
      const after = cursor ? atob(cursor) : ''
      const keys = [...files.keys()].filter((k) => k.startsWith(prefix) && k > after).sort()
      const page = keys.slice(0, limit)
      const truncated = keys.length > limit

      return {
        cursor: truncated ? btoa(page[page.length - 1]!) : undefined,
        objects: page.map((key) => ({ key, size: files.get(key)!.body.length, uploaded: files.get(key)!.uploaded })),
        truncated,
      }
    },
  }

  return {
    bucket,
    files,
    put(key: string, text: string | Uint8Array, uploaded = new Date(), contentType = 'application/octet-stream') {
      files.set(key, { body: typeof text === 'string' ? new TextEncoder().encode(text) : text, contentType, uploaded })
    },
  }
}
