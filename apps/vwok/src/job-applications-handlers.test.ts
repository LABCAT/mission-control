import { afterEach, describe, expect, it, vi } from 'vitest'

import { handleJobApplicationsExport, loadJobApplicationsPage, type JobApplicationsEnv } from './job-applications-handlers'

const env: JobApplicationsEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'
const COOKIE = { cookie: 'mc_session=jwt.a.b' }

afterEach(() => vi.unstubAllGlobals())

type Reply = { body?: unknown; headers?: Record<string, string>; status?: number; text?: string }

/** A reply per CMS path substring; anything unmatched is a 500. */
const mockCMS = (routes: Record<string, Reply>) => {
  const spy = vi.fn(async (input: unknown, _init?: unknown) => {
    const url = String(input)
    const key = Object.keys(routes).find((candidate) => url.includes(candidate))
    if (!key) return new Response('{}', { status: 500 })
    const reply = routes[key]!

    return reply.text !== undefined
      ? new Response(reply.text, { headers: reply.headers, status: reply.status ?? 200 })
      : Response.json(reply.body ?? {}, { status: reply.status ?? 200 })
  })
  vi.stubGlobal('fetch', spy)

  return spy
}

const JOBS = { jobs: [{ actions: [], expiresAt: null, id: 7, planId: null, publishedAt: null, status: 'published', title: 'Cook' }], organisation: { id: 1, name: 'Acme' }, truncated: false }
const LIST = {
  docs: [
    {
      applicant: { email: 'a@x.test', name: 'Ana', phone: '555' },
      appliedAt: '2026-12-01T00:00:00Z',
      coverLetter: { filename: 'c.pdf', url: 'javascript:alert(1)' },
      cv: { filename: 'cv.pdf', url: 'https://cms.example/api/application-files/download/3?exp=1&sig=s' },
      id: 5,
      job: { id: 7, title: 'Cook' },
      message: 'Hello',
    },
  ],
  linksExpireAt: '2026-12-08T00:00:00Z',
  page: 1,
  totalDocs: 1,
  totalPages: 1,
}

const get = (path: string, headers: Record<string, string> = COOKIE) => new Request(`${ORIGIN}${path}`, { headers })

describe('employer applications page @S-052', () => {
  it('shows one job\'s applications through the CMS endpoint, with the session and site key', async () => {
    const spy = mockCMS({ '/account/jobs': { body: JOBS }, '/api/applications/for-job/7': { body: LIST } })
    const page = await loadJobApplicationsPage(get('/account/job-applications?job=7'), env)

    expect(page.kind).toBe('ready')
    if (page.kind !== 'ready') return
    expect(page.data.applications[0]).toMatchObject({ email: 'a@x.test', name: 'Ana' })
    expect(page.data.applications[0]!.cv?.url).toContain('/download/3')
    // A link that is not http(s) is dropped.
    expect(page.data.applications[0]!.coverLetter).toBeNull()
    const forJob = spy.mock.calls.find(([url]) => String(url).includes('/for-job/7'))!
    expect(String(forJob[0])).toMatch(/^https:\/\/cms\.example\/api\/applications\/for-job\/7\?page=1/)
    expect((forJob[1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer jwt.a.b', 'x-site-key': 'sk_test' })
  })

  it('shows another organisation\'s job (a CMS 404) as not found, with no applications', async () => {
    mockCMS({ '/account/jobs': { body: JOBS }, '/api/applications/for-job/99': { body: { error: 'not_found' }, status: 404 } })
    const page = await loadJobApplicationsPage(get('/account/job-applications?job=99'), env)

    expect(page.kind).toBe('pick')
    if (page.kind === 'pick') expect(page.notice).toMatch(/could not find that job/)
  })

  it('never lets a malformed job id reach the CMS', async () => {
    const spy = mockCMS({ '/account/jobs': { body: JOBS } })
    const page = await loadJobApplicationsPage(get('/account/job-applications?job=../../x'), env)

    expect(page.kind).toBe('pick')
    expect(spy.mock.calls.some(([url]) => String(url).includes('/api/applications/'))).toBe(false)
  })

  it('sends a visitor with no session to sign-in, and clears a session the CMS rejects', async () => {
    const spy = mockCMS({})
    expect(await loadJobApplicationsPage(get('/account/job-applications', {}), env)).toMatchObject({ kind: 'redirect' })
    expect(spy).not.toHaveBeenCalled()

    mockCMS({ '/account/jobs': { status: 401 } })
    const page = await loadJobApplicationsPage(get('/account/job-applications'), env)
    expect(page.kind).toBe('redirect')
    if (page.kind === 'redirect') expect(page.cookies.join('\n')).toMatch(/mc_session=; HttpOnly; Max-Age=0/)
  })
})

describe('employer applications CSV @S-052', () => {
  it('passes the CMS CSV through, private and never cached', async () => {
    const csv = '\ufeffApplied at,Job\r\n2026-12-01,Cook\r\n'
    mockCMS({ '/for-job/7/csv': { headers: { 'content-type': 'text/csv; charset=utf-8' }, text: csv } })
    const response = await handleJobApplicationsExport(get('/account/job-applications/export?job=7'), env)

    expect(response.status).toBe(200)
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer())).toBe(csv)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="applications-job-7.csv"')
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
  })

  it('refuses another organisation\'s job with a 404 and no CSV body', async () => {
    mockCMS({ '/for-job/99/csv': { body: { error: 'not_found' }, status: 404 } })
    const response = await handleJobApplicationsExport(get('/account/job-applications/export?job=99'), env)

    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).not.toMatch(/csv/)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('does not call the CMS without a session or with a malformed job id', async () => {
    const spy = mockCMS({})
    expect((await handleJobApplicationsExport(get('/account/job-applications/export?job=7', {}), env)).status).toBe(303)
    expect((await handleJobApplicationsExport(get('/account/job-applications/export?job=a/b'), env)).status).toBe(404)
    expect(spy).not.toHaveBeenCalled()
  })

  it('does not serve a CMS answer that is not CSV', async () => {
    mockCMS({ '/for-job/7/csv': { headers: { 'content-type': 'text/html' }, text: '<p>oops</p>' } })

    expect((await handleJobApplicationsExport(get('/account/job-applications/export?job=7'), env)).status).toBe(503)
  })
})
