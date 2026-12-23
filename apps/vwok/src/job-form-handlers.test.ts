import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadPlanChoice, runJobFormPage, type JobFormEnv } from './job-form-handlers'

const env: JobFormEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'
const COOKIE = { cookie: 'mc_session=jwt.a.b' }

afterEach(() => vi.unstubAllGlobals())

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
    if (url.includes('/api/job-types')) return Response.json(taxonomy([{ id: 3, name: 'Full time' }]))
    if (url.includes('/api/job-categories')) return Response.json(taxonomy([{ id: 1, name: 'Tourism' }]))
    if (url.includes('/api/locations')) return Response.json(taxonomy([{ id: 2, name: 'Port Vila' }]))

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
    expect(page.options.types).toEqual([{ id: 3, name: 'Full time' }])
    expect(page.options.categories).toEqual([{ id: 1, name: 'Tourism' }])
    expect(page.options.locations).toEqual([{ id: 2, name: 'Port Vila' }])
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
  it('lists the plans for a job, each leading to checkout', async () => {
    mockCMS()
    const page = await loadPlanChoice(get('/account/checkout/plan?job=12'), env)

    expect(page).toMatchObject({ jobId: '12', kind: 'ready' })
    expect(page.kind === 'ready' && page.plans).toEqual([
      { currency: 'VUV', description: 'Thirty days', durationDays: 30, id: 5, name: 'Standard', price: 10_000 },
    ])
  })

  it('needs a session and a safe job id', async () => {
    mockCMS()
    expect((await loadPlanChoice(get('/account/checkout/plan?job=12', {}), env)).kind).toBe('redirect')
    expect((await loadPlanChoice(get('/account/checkout/plan?job=../x'), env)).kind).toBe('invalid')
    expect((await loadPlanChoice(get('/account/checkout/plan'), env)).kind).toBe('invalid')
  })
})
