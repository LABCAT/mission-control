/**
 * The site's side of "My applications" (PJ-83): a typed client for the CMS endpoint
 * `GET /api/applications/mine` and the shaping of its rows. Server-side only, so the site key and
 * the seeker's session token never reach a browser. The site key makes the CMS answer for this
 * site's tenant only.
 */

export const MY_APPLICATIONS_PATH = '/account/applications'

export type MyApplicationsClient = {
  cmsUrl: string
  fetch?: typeof fetch
  siteKey: string
}

export type ApplicationDoc = {
  createdAt?: string
  id: number | string
  /** Derived by the CMS from the job: still `open`, `closed`, or the job is `unavailable`. */
  status?: 'closed' | 'open' | 'unavailable'
  job?: null | { expiresAt?: null | string; id?: number | string; slug?: null | string; status?: null | string; title?: null | string }
}

export type ApplicationRow = {
  /** The job has closed since. The application stays listed. */
  closed: boolean
  /** What the seeker is told: the application was sent, and whether the job is still open. */
  statusLabel: string
  href: null | string
  id: number | string
  sentAt: null | string
  title: string
}

export type MyApplicationsResult = { ok: true; value: ApplicationDoc[] } | { ok: false; status: number }

const TIMEOUT_MS = 5_000

const fetchPage = async (client: MyApplicationsClient, token: string, page: number) => {
  try {
    const response = await (client.fetch ?? fetch)(
      `${client.cmsUrl.replace(/\/$/, '')}/api/applications/mine?page=${page}`,
      {
        headers: { accept: 'application/json', authorization: `Bearer ${token}`, 'x-site-key': client.siteKey },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    )

    return { body: (await response.json().catch(() => null)) as null | Record<string, any>, status: response.status }
  } catch {
    return { body: null, status: 502 }
  }
}

/** Every application of the seeker on this site, following all pages; an error rather than a partial list. */
export const listMyApplications = async (
  client: MyApplicationsClient,
  token: string,
): Promise<MyApplicationsResult> => {
  const docs: ApplicationDoc[] = []
  for (let page = 1; ; page += 1) {
    const { body, status } = await fetchPage(client, token, page)
    if (status !== 200 || !Array.isArray(body?.docs)) return { ok: false, status }
    docs.push(...(body.docs as ApplicationDoc[]))
    if (body.docs.length === 0 || page >= (typeof body.totalPages === 'number' ? body.totalPages : 1)) break
  }

  return { ok: true, value: docs }
}

export const APPLICATION_STATUS_LABELS = {
  closed: 'Sent. The job has closed',
  open: 'Sent. The job is still open',
  unavailable: 'Sent. The job was removed',
} as const

export const applicationRows = (docs: ApplicationDoc[], now: Date = new Date()): ApplicationRow[] =>
  docs.map((doc) => {
    const job = doc.job ?? null
    const slug = job?.slug?.trim()

    const closed =
      job === null ||
      (job.status !== undefined && job.status !== null && job.status !== 'published') ||
      (typeof job.expiresAt === 'string' && Date.parse(job.expiresAt) <= now.getTime())
    const status = doc.status ?? (job === null ? 'unavailable' : closed ? 'closed' : 'open')

    return {
      closed,
      href: slug ? `/jobs/${encodeURIComponent(slug)}` : null,
      id: doc.id,
      sentAt: doc.createdAt ?? null,
      statusLabel: APPLICATION_STATUS_LABELS[status],
      title: job?.title?.trim() || 'Job no longer available',
    }
  })
