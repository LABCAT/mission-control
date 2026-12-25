import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { handleJobPdf, loadJobPreviewPage, loadPlanChoice, runJobFormPage, type JobFormEnv } from './job-form-handlers'

const env: JobFormEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'
const COOKIE = { cookie: 'mc_session=jwt.a.b' }

afterEach(() => vi.unstubAllGlobals())

let tenantJobForm: { categoryEditable?: boolean; requireCategory?: boolean } = {}
beforeEach(() => {
  tenantJobForm = {}
})

const taxonomy = (docs: unknown[]) => ({ docs, hasNextPage: false, page: 1, totalDocs: docs.length, totalPages: 1 })

/** Account calls answer from `account`; taxonomy and plan reads answer with fixed lists. */
const mockCMS = (account: { body?: unknown; status?: number } = {}, { taxonomies = true } = {}) => {
  const spy = vi.fn(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/account/')) return Response.json(account.body ?? {}, { status: account.status ?? 200 })
    if (!taxonomies) throw new Error('down')
    if (url.includes('/api/plans')) {
      return Response.json(taxonomy([{ currency: 'VUV', description: 'Thirty days', durationDays: 30, id: 5, name: 'Standard', price: 10_000 }]))
    }
    if (url.includes('/api/job-types')) return Response.json(taxonomy([{ id: 3, name: 'Full time' }, { id: 4, isVolunteer: true, name: 'Voluntary' }]))
    if (url.includes('/api/job-categories')) return Response.json(taxonomy([{ id: 1, name: 'Tourism' }]))
    if (url.includes('/api/locations')) return Response.json(taxonomy([{ id: 2, name: 'Port Vila', parent: { id: 9 } }, { id: 9, name: 'Efate', parent: null }]))
    if (url.includes('/api/salary-bands')) return Response.json(taxonomy([{ id: 6, name: 'Voluntary', slug: 'voluntary' }, { id: 7, name: 'VT 50,000+', slug: 'vt-50000' }]))
    if (url.includes('/tenant-settings')) return Response.json({ jobForm: tenantJobForm, name: 'Vanuatu Wok', slug: 'vwok' })

    return Response.json(taxonomy([]))
  })
  vi.stubGlobal('fetch', spy)

  return spy
}

const accountCalls = (spy: ReturnType<typeof mockCMS>) =>
  spy.mock.calls.filter(([url]) => String(url).includes('/account/')) as unknown as [string, RequestInit][]

const post = (fields: [string, string][], headers: Record<string, string> = { ...COOKIE, origin: ORIGIN }, path = '/account/jobs/new') => {
  const body = new URLSearchParams()
  for (const [key, value] of fields) body.append(key, value)

  return new Request(`${ORIGIN}${path}`, { body, headers, method: 'POST' })
}

const get = (path: string, headers: Record<string, string> = COOKIE) => new Request(`${ORIGIN}${path}`, { headers })

const JOB = { id: 12, status: 'draft', title: 'Chef', jobType: 3, categories: [1], location: [2], description: 'Cook.' }

describe('job form page @S-026', () => {
  it('shows an empty form with the CMS taxonomies as choices', async () => {
    mockCMS()
    const page = await runJobFormPage(get('/account/jobs/new'), env, null)

    expect(page.kind).toBe('ready')
    if (page.kind !== 'ready') return
    expect(page.form.title).toBe('')
    expect(page.options.types).toEqual([{ id: 3, isVolunteer: false, name: 'Full time' }, { id: 4, isVolunteer: true, name: 'Voluntary' }])
    expect(page.options.categories).toEqual([{ id: 1, name: 'Tourism' }])
    expect(page.options.locations).toEqual([{ id: 2, name: 'Port Vila', parent: 9 }, { id: 9, name: 'Efate', parent: null }])
  })

  it('offers the salary bands and marks the Voluntary one, the default of a volunteer type @S-029', async () => {
    mockCMS()
    const page = await runJobFormPage(get('/account/jobs/new'), env, null)

    expect(page.kind === 'ready' && page.options.salaryBands).toEqual([
      { id: 6, name: 'Voluntary', voluntary: true },
      { id: 7, name: 'VT 50,000+', voluntary: false },
    ])
  })

  it('reads the tenant’s category rules, and keeps the old site’s rules when the CMS cannot say @S-028', async () => {
    tenantJobForm = { categoryEditable: false, requireCategory: false }
    mockCMS()
    const set = await runJobFormPage(get('/account/jobs/new'), env, null)
    expect(set.kind === 'ready' && set.options.settings).toEqual({ categoryEditable: false, requireCategory: false })

    tenantJobForm = {}
    const defaults = await runJobFormPage(get('/account/jobs/new'), env, null)
    expect(defaults.kind === 'ready' && defaults.options.settings).toEqual({ categoryEditable: true, requireCategory: true })

    mockCMS({}, { taxonomies: false })
    const down = await runJobFormPage(get('/account/jobs/new'), env, null)
    expect(down.kind === 'ready' && down.options.settings).toEqual({ categoryEditable: true, requireCategory: true })
  })

  it('posts every chosen location and the salary band, and nothing the form does not own @S-030 @S-029', async () => {
    const spy = mockCMS({ body: { job: { ...JOB, id: 12 } }, status: 201 })
    await runJobFormPage(post([['title', 'Guide'], ['jobType', '4'], ['categories', '1'], ['location', '2'], ['location', '9'], ['salaryBand', '6']]), env, null)

    const [[, init]] = accountCalls(spy)
    expect(JSON.parse(String(init.body))).toMatchObject({ jobType: '4', location: ['2', '9'], salaryBand: '6', title: 'Guide' })
  })

  it('still shows the form when the taxonomies cannot be read', async () => {
    mockCMS({}, { taxonomies: false })
    const page = await runJobFormPage(get('/account/jobs/new'), env, null)

    expect(page.kind === 'ready' && page.options.types).toEqual([])
  })

  it('sends a signed-out visitor to sign in and back', async () => {
    mockCMS()
    const page = await runJobFormPage(get('/account/jobs/new', {}), env, null)

    expect(page.kind).toBe('redirect')
    expect(page.kind === 'redirect' && page.location).toContain(encodeURIComponent('/account/jobs/new'))
  })

  it('saves the first step as a draft without status, plan, tenant or organisation and goes on to the details step', async () => {
    const spy = mockCMS({ body: { job: JOB }, status: 201 })
    const page = await runJobFormPage(
      post([['title', ' Chef '], ['jobType', '3'], ['categories', '1'], ['location', '2'], ['applyOnline', 'on'], ['status', 'live'], ['plan', '5'], ['tenant', '9']]),
      env,
      null,
    )

    expect(page).toMatchObject({ kind: 'redirect', location: '/account/jobs/12/edit' })
    const [[url, init]] = accountCalls(spy)
    expect(url).toContain('/account/jobs')
    expect(init.method).toBe('POST')
    const sent = JSON.parse(init.body as string)
    expect(sent).toMatchObject({ applyOnline: true, categories: ['1'], jobType: '3', location: ['2'], title: 'Chef' })
    expect(sent).not.toHaveProperty('status')
    expect(sent).not.toHaveProperty('plan')
    expect(sent).not.toHaveProperty('tenant')
    expect(sent).not.toHaveProperty('organisation')
  })

  it('keeps online applying on when the first step posts no checkbox @S-026', async () => {
    const spy = mockCMS({ body: { job: JOB }, status: 201 })
    await runJobFormPage(post([['title', 'Chef'], ['jobType', '3'], ['categories', '1'], ['location', '2']]), env, null)

    const [[, init]] = accountCalls(spy)
    expect(JSON.parse(init.body as string)).toMatchObject({ applyOnline: true })
  })

  it('saves the details step on the existing draft and goes on to the plan choice', async () => {
    const spy = mockCMS({ body: { job: JOB } })
    const page = await runJobFormPage(post([['title', 'Chef']], undefined, '/account/jobs/12/edit'), env, '12')

    expect(page).toMatchObject({ kind: 'redirect', location: '/account/checkout/plan?job=12' })
    expect(accountCalls(spy)[0]![0]).toMatch(/\/account\/jobs\/12$/)
  })

  it('re-renders with what was typed and the problems when the CMS refuses the form', async () => {
    mockCMS({
      body: { error: { code: 'invalid_job', problems: [{ field: 'applicationsRecipient', message: 'Enter a valid email address.' }] } },
      status: 400,
    })
    const page = await runJobFormPage(post([['title', 'Chef'], ['applicationsRecipient', 'nope']]), env, null)

    expect(page.kind).toBe('ready')
    if (page.kind !== 'ready') return
    expect(page.error).toBe('invalid_job')
    expect(page.form.title).toBe('Chef')
    expect(page.form.applicationsRecipient).toBe('nope')
    expect(page.problems).toEqual([{ field: 'applicationsRecipient', message: 'Enter a valid email address.' }])
  })

  it('refuses a post from another origin without calling the CMS', async () => {
    const spy = mockCMS()
    const page = await runJobFormPage(post([['title', 'Chef']], { ...COOKIE, origin: 'https://evil.example' }), env, null)

    expect(page.kind).toBe('forbidden')
    expect(accountCalls(spy)).toHaveLength(0)
  })

  it('loads a draft to resume it, and treats an unknown or malformed one as not found', async () => {
    mockCMS({ body: { job: JOB } })
    const page = await runJobFormPage(get('/account/jobs/12/edit'), env, '12')
    expect(page.kind === 'ready' && page.form).toMatchObject({ id: 12, jobType: 3, title: 'Chef' })

    mockCMS({ body: { error: { code: 'not_found' } }, status: 404 })
    expect((await runJobFormPage(get('/account/jobs/99/edit'), env, '99')).kind).toBe('not-found')
    expect((await runJobFormPage(get('/account/jobs/x/edit'), env, '../x')).kind).toBe('not-found')
  })

  it('is unavailable when the CMS is not configured', async () => {
    expect((await runJobFormPage(get('/account/jobs/new'), {}, null)).kind).toBe('unavailable')
  })
})

describe('plan choice @S-026', () => {
  const STANDARD = { currency: 'VUV', description: 'Thirty days', durationDays: 30, id: 5, name: 'Standard', price: 10_000 }

  it('lists the plans the CMS says this job may buy, each leading to checkout @S-036', async () => {
    const spy = mockCMS({ body: { plans: [STANDARD] } })
    const page = await loadPlanChoice(get('/account/checkout/plan?job=12'), env)

    expect(page).toMatchObject({ jobId: '12', kind: 'ready' })
    expect(page.kind === 'ready' && page.plans).toEqual([STANDARD])
    const [url, init] = accountCalls(spy)[0]
    expect(url).toContain('/account/checkout/plans')
    expect(JSON.parse(String(init.body))).toMatchObject({ jobId: '12' })
  })

  it('offers no plan the CMS left out, and treats a job that is not the employer’s as not found @S-036', async () => {
    mockCMS({ body: { plans: [] } })
    expect(await loadPlanChoice(get('/account/checkout/plan?job=12'), env)).toEqual({ jobId: '12', kind: 'ready', plans: [] })

    mockCMS({ body: { error: { code: 'not_found' } }, status: 404 })
    expect((await loadPlanChoice(get('/account/checkout/plan?job=12'), env)).kind).toBe('invalid')

    mockCMS({ body: {}, status: 500 })
    expect((await loadPlanChoice(get('/account/checkout/plan?job=12'), env)).kind).toBe('unavailable')
  })

  it('needs a session and a safe job id', async () => {
    mockCMS()
    expect((await loadPlanChoice(get('/account/checkout/plan?job=12', {}), env)).kind).toBe('redirect')
    expect((await loadPlanChoice(get('/account/checkout/plan?job=../x'), env)).kind).toBe('invalid')
    expect((await loadPlanChoice(get('/account/checkout/plan'), env)).kind).toBe('invalid')
  })
})

const LIVE = { ...JOB, status: 'published' }

describe('editing a live job @S-042', () => {
  it('saves it and goes back to the dashboard, not on to a plan, with a notice that it is live', async () => {
    mockCMS({ body: { job: LIVE } })
    const page = await runJobFormPage(post([['title', 'Head chef']], undefined, '/account/jobs/12/edit'), env, '12')

    expect(page).toEqual({ cookies: [], kind: 'redirect', location: '/account?notice=job_updated' })
  })

  it('opens a live job with its status, so the form can say it is live', async () => {
    mockCMS({ body: { job: LIVE } })
    const page = await runJobFormPage(get('/account/jobs/12/edit'), env, '12')

    expect(page.kind === 'ready' && page.form.status).toBe('published')
  })

  it('keeps the live status and the PDF name when the CMS refuses a save', async () => {
    const spy = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/account/') && init?.method === 'POST') {
        return Response.json({ error: { code: 'invalid_job', problems: [{ field: 'title', message: 'Enter a job title.' }] } }, { status: 400 })
      }
      if (url.includes('/account/')) return Response.json({ job: { ...LIVE, pdf: { filename: 'brief.pdf' } } })

      return Response.json(taxonomy([]))
    })
    vi.stubGlobal('fetch', spy)
    const page = await runJobFormPage(post([['title', '']], undefined, '/account/jobs/12/edit'), env, '12')

    expect(page.kind === 'ready' && page.form).toMatchObject({ id: '12', pdfName: 'brief.pdf', status: 'published' })
  })

  it('treats a job the CMS will not let it edit as not found', async () => {
    mockCMS({ body: { error: { code: 'not_found' } }, status: 404 })

    expect((await runJobFormPage(get('/account/jobs/12/edit'), env, '12')).kind).toBe('not-found')
    expect((await runJobFormPage(post([['title', 'x']], undefined, '/account/jobs/12/edit'), env, '12')).kind).toBe('not-found')
  })

  it('answers a refused save in a view-as session with the view-as notice and no change', async () => {
    mockCMS({ body: { error: { code: 'view_as_blocked' } }, status: 403 })
    const page = await runJobFormPage(post([['title', 'x']], undefined, '/account/jobs/12/edit'), env, '12')

    expect(page.kind === 'ready' && page.error).toBe('view_as_blocked')
  })
})

describe('job preview page @S-035', () => {
  const PREVIEW_JOB = { id: 12, organisation: { name: 'Brew' }, slug: 'chef', status: 'draft', title: 'Chef' }

  it('builds the public job view with the private preview path, noindex and no live URL', async () => {
    const spy = mockCMS({ body: { job: PREVIEW_JOB } })
    const page = await loadJobPreviewPage(get('/account/jobs/12/preview'), env, '12')

    expect(page.kind).toBe('ready')
    if (page.kind !== 'ready') return
    expect(page.view.detail).toMatchObject({ organisation: { name: 'Brew' }, title: 'Chef', url: '/account/jobs/12/preview' })
    expect(page.view.noindex).toBe(true)
    expect(page.view.jsonLd).toBeUndefined()
    expect(accountCalls(spy)[0]![0]).toMatch(/\/account\/jobs\/12\/preview$/)
  })

  it('sends a signed-out visitor to sign in and back, and hides a job that is not theirs', async () => {
    mockCMS({ body: { job: PREVIEW_JOB } })
    const out = await loadJobPreviewPage(get('/account/jobs/12/preview', {}), env, '12')
    expect(out.kind === 'redirect' && out.location).toContain(encodeURIComponent('/account/jobs/12/preview'))

    mockCMS({ body: { error: { code: 'not_found' } }, status: 404 })
    expect((await loadJobPreviewPage(get('/account/jobs/99/preview'), env, '99')).kind).toBe('not-found')
    expect((await loadJobPreviewPage(get('/account/jobs/x/preview'), env, '../x')).kind).toBe('not-found')
  })

  it('clears an expired session, and is unavailable when the CMS is down or unconfigured', async () => {
    mockCMS({ body: { error: { code: 'not_authenticated' } }, status: 401 })
    const expired = await loadJobPreviewPage(get('/account/jobs/12/preview'), env, '12')
    expect(expired.kind).toBe('redirect')

    mockCMS({ body: {}, status: 500 })
    expect((await loadJobPreviewPage(get('/account/jobs/12/preview'), env, '12')).kind).toBe('unavailable')
    expect((await loadJobPreviewPage(get('/account/jobs/12/preview'), {}, '12')).kind).toBe('unavailable')
  })
})

describe('job PDF post @S-034', () => {
  const upload = (file: File | null, { headers = { ...COOKIE, origin: ORIGIN } as Record<string, string>, remove = false, length = '2048' } = {}) => {
    const body = new FormData()
    if (file) body.set('pdf', file)
    if (remove) body.set('remove', '1')

    return new Request(`${ORIGIN}/account/jobs/12/pdf`, { body, headers: { ...headers, 'content-length': length }, method: 'POST' })
  }
  const pdf = new File(['%PDF-1.4'], 'brief.pdf', { type: 'application/pdf' })

  it('forwards the file to the CMS and goes back to the form with a notice key', async () => {
    const spy = mockCMS({ body: { job: { ...JOB, pdf: { filename: 'brief.pdf' } } } })
    const response = await handleJobPdf(upload(pdf), env, '12')

    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('/account/jobs/12/edit?pdf=pdf_saved')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const [[url, init]] = accountCalls(spy)
    expect(url).toMatch(/\/account\/jobs\/12\/pdf$/)
    expect((init.body as FormData).get('pdf')).toBeInstanceOf(File)
  })

  it('removes the PDF when asked', async () => {
    const spy = mockCMS({ body: { job: JOB } })
    const response = await handleJobPdf(upload(null, { remove: true }), env, '12')

    expect(response.headers.get('location')).toBe('/account/jobs/12/edit?pdf=pdf_removed')
    expect(accountCalls(spy)[0]![1].method).toBe('DELETE')
  })

  it('refuses another origin, a bad id, a missing session, an oversized body and a missing file before the CMS is asked', async () => {
    const spy = mockCMS({ body: { job: JOB } })

    expect((await handleJobPdf(upload(pdf, { headers: { ...COOKIE, origin: 'https://evil.example' } }), env, '12')).status).toBe(403)
    expect((await handleJobPdf(upload(pdf), env, '../x')).status).toBe(404)
    expect((await handleJobPdf(upload(pdf, { headers: { origin: ORIGIN } }), env, '12')).headers.get('location')).toContain('sign-in')
    expect((await handleJobPdf(upload(pdf, { length: String(12 * 1024 * 1024) }), env, '12')).headers.get('location')).toBe('/account/jobs/12/edit?pdf=invalid_job')
    expect((await handleJobPdf(upload(pdf, { length: '' }), env, '12')).headers.get('location')).toBe('/account/jobs/12/edit?pdf=invalid_job')
    expect((await handleJobPdf(upload(null), env, '12')).headers.get('location')).toBe('/account/jobs/12/edit?pdf=invalid_job')
    expect(accountCalls(spy)).toHaveLength(0)
  })

  it('turns the CMS’s refusals into notice keys, never text', async () => {
    mockCMS({ body: { error: { code: 'view_as_blocked' } }, status: 403 })
    expect((await handleJobPdf(upload(pdf), env, '12')).headers.get('location')).toBe('/account/jobs/12/edit?pdf=view_as_blocked')

    mockCMS({ body: { error: { code: 'invalid_job', problems: [{ field: 'pdf', message: '<script>' }] } }, status: 400 })
    expect((await handleJobPdf(upload(pdf), env, '12')).headers.get('location')).toBe('/account/jobs/12/edit?pdf=invalid_job')

    mockCMS({ body: {}, status: 404 })
    expect((await handleJobPdf(upload(pdf), env, '12')).headers.get('location')).toBe('/account/jobs/12/edit?pdf=not_found')
  })

  it('shows only a known notice after an upload, whatever the query says', async () => {
    mockCMS({ body: { job: JOB } })
    const known = await runJobFormPage(get('/account/jobs/12/edit?pdf=pdf_saved'), env, '12')
    expect(known.kind === 'ready' && known.error).toBe('pdf_saved')

    const unknown = await runJobFormPage(get('/account/jobs/12/edit?pdf=%3Cb%3Ehi'), env, '12')
    expect(unknown.kind === 'ready' && unknown.error).toBeNull()
  })
})
