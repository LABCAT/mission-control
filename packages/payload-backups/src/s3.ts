/**
 * A small S3 client (SigV4 over fetch) for the off-site destination. Works on every S3-compatible
 * provider (Backblaze B2, Wasabi, AWS, MinIO...) and in Workers, without the AWS SDK.
 */
import { bytesToHex } from './crypto'

export type S3Options = {
  accessKeyId: string
  bucket: string
  /** `https://s3.us-west-004.backblazeb2.com`. No bucket in it. */
  endpoint: string
  fetch?: typeof fetch
  /** Path style (`endpoint/bucket/key`) is the default; set false for `bucket.host`. */
  forcePathStyle?: boolean
  /** The clock used to sign. Tests only. */
  now?: () => Date
  region: string
  secretAccessKey: string
}

export type S3Object = { etag: string; key: string; lastModified: Date; size: number }

export class S3Error extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'S3Error'
    this.status = status
  }
}

const encoder = new TextEncoder()
const sha256 = async (data: Uint8Array | string) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', (typeof data === 'string' ? encoder.encode(data) : data) as BufferSource))
const hmac = async (key: Uint8Array | string, data: string) => {
  const raw = typeof key === 'string' ? encoder.encode(key) : key
  const imported = await crypto.subtle.importKey('raw', raw as BufferSource, { hash: 'SHA-256', name: 'HMAC' }, false, ['sign'])

  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, encoder.encode(data)))
}
const rfc3986 = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
const encodePath = (key: string) => key.split('/').map(rfc3986).join('/')

const decodeXml = (value: string) =>
  value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
const tag = (xml: string, name: string) => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml)

  return match ? decodeXml(match[1]!) : undefined
}
const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const stamp = (date: Date) => date.toISOString().replace(/[:-]|\.\d{3}/g, '')

/** What a failed response says, cut short, and never anything that was sent. */
const failure = async (action: string, response: Response) => {
  const text = await response.text().catch(() => '')
  const detail = [tag(text, 'Code'), tag(text, 'Message')].filter(Boolean).join(': ')

  return new S3Error(`${action} failed (${response.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`, response.status)
}

export type PutOptions = { body: Uint8Array; contentType?: string; metadata?: Record<string, string> }

export const createS3 = (options: S3Options) => {
  const doFetch = options.fetch ?? fetch
  const endpoint = new URL(options.endpoint)
  const pathStyle = options.forcePathStyle !== false

  const location = (key: string, query: Record<string, string> = {}) => {
    const url = new URL(endpoint.toString())
    if (pathStyle) url.pathname = `/${rfc3986(options.bucket)}${key ? `/${encodePath(key)}` : ''}`
    else {
      url.hostname = `${options.bucket}.${endpoint.hostname}`
      url.pathname = key ? `/${encodePath(key)}` : '/'
    }
    const search = Object.entries(query)
      .map(([k, v]) => [rfc3986(k), rfc3986(v)] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([k, v]) => `${k}=${v}`)
      .join('&')
    url.search = search

    return { canonicalQuery: search, host: url.host, path: url.pathname, url }
  }

  const signingKey = async (date: string) =>
    hmac(await hmac(await hmac(await hmac(`AWS4${options.secretAccessKey}`, date), options.region), 's3'), 'aws4_request')

  const send = async (
    method: string,
    key: string,
    { body, headers = {}, query = {} }: { body?: Uint8Array; headers?: Record<string, string>; query?: Record<string, string> } = {},
  ) => {
    const { canonicalQuery, host, path, url } = location(key, query)
    const now = (options.now ?? (() => new Date()))()
    const amzDate = stamp(now)
    const day = amzDate.slice(0, 8)
    const payloadHash = bytesToHex(await sha256(body ?? new Uint8Array(0)))
    const all: Record<string, string> = { ...headers, host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate }
    const names = Object.keys(all).map((n) => n.toLowerCase()).sort()
    const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), v.trim()]))
    const canonical = [
      method,
      path,
      canonicalQuery,
      names.map((n) => `${n}:${lower[n]}\n`).join(''),
      names.join(';'),
      payloadHash,
    ].join('\n')
    const scope = `${day}/${options.region}/s3/aws4_request`
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, bytesToHex(await sha256(canonical))].join('\n')
    const signature = bytesToHex(await hmac(await signingKey(day), toSign))
    const authorization = `AWS4-HMAC-SHA256 Credential=${options.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`
    const { host: _host, ...sendHeaders } = lower

    return doFetch(url, {
      body: body as BodyInit | undefined,
      headers: { ...sendHeaders, authorization },
      method,
    })
  }

  /** Retries 5xx, 429 and network errors a few times; everything else is the caller's to read. */
  const retrying = async (run: () => Promise<Response>) => {
    let last: unknown
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const response = await run()
        if (response.status < 500 && response.status !== 429) return response
        last = response
        if (attempt < 3) await response.body?.cancel()
      } catch (error) {
        last = error
      }
      await new Promise((resolve) => setTimeout(resolve, 200 * 2 ** attempt))
    }
    if (last instanceof Response) return last
    throw new S3Error(`Could not reach the backup destination: ${last instanceof Error ? last.message.slice(0, 200) : 'network error'}`, 0)
  }

  const metaHeaders = (metadata: Record<string, string> = {}) =>
    Object.fromEntries(Object.entries(metadata).map(([k, v]) => [`x-amz-meta-${k.toLowerCase()}`, v]))

  return {
    async abortMultipart(key: string, uploadId: string) {
      const response = await retrying(() => send('DELETE', key, { query: { uploadId } }))
      await response.body?.cancel()
    },

    async completeMultipart(key: string, uploadId: string, parts: { etag: string; number: number }[]) {
      const xml = `<CompleteMultipartUpload>${parts
        .map((p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`)
        .join('')}</CompleteMultipartUpload>`
      const response = await retrying(() => send('POST', key, { body: encoder.encode(xml), headers: { 'content-type': 'application/xml' }, query: { uploadId } }))
      if (!response.ok) throw await failure('Complete multipart upload', response)
      // S3 can answer 200 with an error body.
      const text = await response.text()
      if (/<Error>/.test(text)) throw new S3Error(`Complete multipart upload failed: ${tag(text, 'Code') ?? 'error'}`, 500)
    },

    async createMultipart(key: string, { contentType, metadata }: Omit<PutOptions, 'body'> = {}) {
      const response = await retrying(() =>
        send('POST', key, { headers: { 'content-type': contentType ?? 'application/octet-stream', ...metaHeaders(metadata) }, query: { uploads: '' } }),
      )
      if (!response.ok) throw await failure('Start multipart upload', response)
      const id = tag(await response.text(), 'UploadId')
      if (!id) throw new S3Error('Start multipart upload failed: no upload id', 500)

      return id
    },

    async delete(key: string) {
      const response = await retrying(() => send('DELETE', key))
      await response.body?.cancel()
      if (!response.ok && response.status !== 404) throw await failure('Delete', response)
    },

    /** `null` when the object does not exist. The body is the caller's to read. */
    async get(key: string): Promise<null | Response> {
      const response = await retrying(() => send('GET', key))
      if (response.status === 404) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok) throw await failure('Download', response)

      return response
    },

    async list({ maxKeys = 1000, prefix = '', startAfter, token }: { maxKeys?: number; prefix?: string; startAfter?: string; token?: string } = {}) {
      const query: Record<string, string> = { 'list-type': '2', 'max-keys': String(maxKeys), prefix }
      if (startAfter) query['start-after'] = startAfter
      if (token) query['continuation-token'] = token
      const response = await retrying(() => send('GET', '', { query }))
      if (!response.ok) throw await failure('List', response)
      const xml = await response.text()
      const objects: S3Object[] = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map((match) => ({
        etag: (tag(match[1]!, 'ETag') ?? '').replace(/"/g, ''),
        key: tag(match[1]!, 'Key') ?? '',
        lastModified: new Date(tag(match[1]!, 'LastModified') ?? 0),
        size: Number(tag(match[1]!, 'Size') ?? 0),
      }))

      return { next: tag(xml, 'IsTruncated') === 'true' ? tag(xml, 'NextContinuationToken') : undefined, objects }
    },

    /** A link anyone holding it can use to read the object until it expires. */
    async presignGet(key: string, expiresSeconds = 900) {
      const now = (options.now ?? (() => new Date()))()
      const amzDate = stamp(now)
      const day = amzDate.slice(0, 8)
      const scope = `${day}/${options.region}/s3/aws4_request`
      const base = location(key, {
        'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
        'X-Amz-Credential': `${options.accessKeyId}/${scope}`,
        'X-Amz-Date': amzDate,
        'X-Amz-Expires': String(expiresSeconds),
        'X-Amz-SignedHeaders': 'host',
      })
      const canonical = ['GET', base.path, base.canonicalQuery, `host:${base.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n')
      const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, bytesToHex(await sha256(canonical))].join('\n')
      const signature = bytesToHex(await hmac(await signingKey(day), toSign))

      return `${base.url.toString()}&X-Amz-Signature=${signature}`
    },

    async put(key: string, { body, contentType, metadata }: PutOptions) {
      const response = await retrying(() =>
        send('PUT', key, { body, headers: { 'content-type': contentType ?? 'application/octet-stream', ...metaHeaders(metadata) } }),
      )
      if (!response.ok) throw await failure('Upload', response)
      await response.body?.cancel()
    },

    async uploadPart(key: string, uploadId: string, number: number, body: Uint8Array) {
      const response = await retrying(() => send('PUT', key, { body, query: { partNumber: String(number), uploadId } }))
      if (!response.ok) throw await failure('Upload part', response)
      await response.body?.cancel()
      const etag = response.headers.get('etag')
      if (!etag) throw new S3Error('Upload part failed: no ETag', 500)

      return etag
    },
  }
}

export type S3Client = ReturnType<typeof createS3>
