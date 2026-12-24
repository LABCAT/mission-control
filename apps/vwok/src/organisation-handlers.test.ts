import { afterEach, describe, expect, it, vi } from 'vitest'

import { runOrganisationPage, type OrganisationEnv } from './organisation-handlers'

const env: OrganisationEnv = { CMS_URL: 'https://cms.example', SITE_KEY: 'sk_test' }
const ORIGIN = 'https://vanuatuwok.vu'
const COOKIE = { cookie: 'mc_session=jwt.a.b' }
const URL_ = `${ORIGIN}/account/organisation`

afterEach(() => vi.unstubAllGlobals())

type Reply = { body?: unknown; status?: number }

/** One reply per CMS call, in order; the last one repeats. */
const mockCMS = (...replies: Reply[]) => {
  let index = 0
  const spy = vi.fn(async (..._args: unknown[]) => {
    const reply = replies[Math.min(index++, replies.length - 1)]!

    return Response.json(reply.body ?? {}, { status: reply.status ?? 200 })
  })
  vi.stubGlobal('fetch', spy)

  return spy
}

const sent = (spy: ReturnType<typeof mockCMS>, call: number) => JSON.parse((spy.mock.calls[call]![1] as RequestInit).body as string)
const post = (fields: Record<string, string>, headers: Record<string, string> = { ...COOKIE, origin: ORIGIN }) =>
  new Request(URL_, { body: new URLSearchParams(fields), headers, method: 'POST' })

const LOADED = {
  body: {
    options: { sizes: [{ label: '1–10 people', value: '1-10' }], types: [{ label: 'Employer', value: 'employer' }, { bad: true }] },
    organisation: {
      about: null,
      billingEmail: 'ap@brew.example',
      id: 4,
      name: 'Brew Co',
      page: 'requested',
      slug: 'brew-co',
      socials: { facebook: 'https://facebook.com/brew' },
      tenant: 9,
      trusted: true,
      type: 'employer',
    },
  },
}

describe('organisation page @S-059', () => {
  it('shows the profile with the options the CMS accepts, and only that', async () => {
    const spy = mockCMS(LOADED)
    const page = await runOrganisationPage(new Request(URL_, { headers: COOKIE }), env)

    expect(page.kind).toBe('ready')
    if (page.kind !== 'ready') return
    expect(page.organisation.form).toMatchObject({ about: '', billingEmail: 'ap@brew.example', name: 'Brew Co', type: 'employer' })
    expect(page.organisation.form.socials.facebook).toBe('https://facebook.com/brew')
    expect(page.organisation.options.types).toEqual([{ label: 'Employer', value: 'employer' }])
    expect(page.organisation.page).toBe('requested')
    expect(JSON.stringify(page)).not.toMatch(/trusted|tenant/)
    expect(String(spy.mock.calls[0]![0])).toBe('https://cms.example/api/tenants/vwok/account/organisation')
    expect((spy.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer jwt.a.b', 'x-site-key': 'sk_test' })
  })

  it('shows a saved notice from its own table only', async () => {
    mockCMS(LOADED)
    expect(await runOrganisationPage(new Request(`${URL_}?notice=saved`, { headers: COOKIE }), env)).toMatchObject({ error: 'saved' })
    expect(await runOrganisationPage(new Request(`${URL_}?notice=%3Cscript%3E`, { headers: COOKIE }), env)).toMatchObject({ error: null })
  })

  it('sends a visitor with no session to sign-in and back, and clears a session the CMS refuses', async () => {
    const spy = mockCMS(LOADED)
    expect(await runOrganisationPage(new Request(URL_), env)).toMatchObject({ kind: 'redirect', location: '/account/sign-in?returnTo=%2Faccount%2Forganisation' })
    expect(spy).not.toHaveBeenCalled()

    mockCMS({ status: 401 })
    const page = await runOrganisationPage(new Request(URL_, { headers: COOKIE }), env)
    expect(page.kind).toBe('redirect')
    if (page.kind === 'redirect') expect(page.cookies.join('\n')).toMatch(/mc_session=; HttpOnly; Max-Age=0/)
  })

  it('tells a colleague who is not the owner, and reports an outage', async () => {
    mockCMS({ body: { error: { code: 'forbidden' } }, status: 403 })
    expect(await runOrganisationPage(new Request(URL_, { headers: COOKIE }), env)).toEqual({ kind: 'forbidden' })
    mockCMS({ status: 500 })
    expect(await runOrganisationPage(new Request(URL_, { headers: COOKIE }), env)).toEqual({ kind: 'unavailable' })
    expect(await runOrganisationPage(new Request(URL_, { headers: COOKIE }), {})).toEqual({ kind: 'unavailable' })
  })
})

describe('organisation form post @S-059', () => {
  it('sends the form fields and the request for a page, and nothing it was not given', async () => {
    const spy = mockCMS(LOADED, { body: { organisation: {} } })
    const page = await runOrganisationPage(
      post({ about: ' Hello ', billingEmail: 'a@b.test', facebook: 'https://f.test', id: '99', name: ' Brew ', pageEnabled: 'on', requestPublicPage: 'on', tenant: '2' }),
      env,
    )

    expect(page).toEqual({ cookies: [], kind: 'redirect', location: '/account/organisation?notice=saved' })
    expect((spy.mock.calls[1]![1] as RequestInit).method).toBe('POST')
    const body = sent(spy, 1)
    expect(body).toMatchObject({ about: 'Hello', billingEmail: 'a@b.test', facebook: 'https://f.test', name: 'Brew', requestPublicPage: true })
    expect(body).not.toHaveProperty('id')
    expect(body).not.toHaveProperty('tenant')
    expect(body).not.toHaveProperty('pageEnabled')
  })

  it('does not ask for a page unless the box was ticked', async () => {
    const spy = mockCMS(LOADED, { body: { organisation: {} } })
    await runOrganisationPage(post({ name: 'Brew' }), env)

    expect(sent(spy, 1).requestPublicPage).toBe(false)
  })

  it('gives a refused form back with what was typed and the problems', async () => {
    mockCMS(LOADED, { body: { error: { code: 'invalid_organisation', problems: [{ field: 'billingEmail', message: 'Enter a valid email address.' }, { nope: 1 }] } }, status: 400 })
    const page = await runOrganisationPage(post({ billingEmail: 'nope', name: 'Typed' }), env)

    expect(page).toMatchObject({ error: 'invalid_organisation', kind: 'ready', problems: [{ field: 'billingEmail', message: 'Enter a valid email address.' }] })
    if (page.kind === 'ready') expect(page.organisation.form).toMatchObject({ billingEmail: 'nope', name: 'Typed' })
  })

  it('says so when a view-as session cannot save', async () => {
    mockCMS(LOADED, { body: { error: { code: 'view_as_blocked' } }, status: 403 })

    expect(await runOrganisationPage(post({ name: 'x' }), env)).toMatchObject({ error: 'view_as_blocked', kind: 'ready' })
  })

  it('refuses a post from another origin without calling the CMS to save', async () => {
    const spy = mockCMS(LOADED, { body: { organisation: {} } })

    expect(await runOrganisationPage(post({ name: 'x' }, { ...COOKIE, origin: 'https://evil.example' }), env)).toEqual({ kind: 'forbidden' })
    expect(spy.mock.calls.every((call) => (call[1] as RequestInit).method === 'GET')).toBe(true)
  })
})

describe('organisation logo and cover @S-059', () => {
  const upload = (intent: string, file?: File, headers: Record<string, string> = { ...COOKIE, origin: ORIGIN }) => {
    const body = new FormData()
    body.set('intent', intent)
    if (file) body.set(intent.replace(/^(upload|remove)-/, ''), file)

    return new Request(URL_, { body, headers, method: 'POST' })
  }
  const PNG = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' })

  it('sends the file to the CMS and comes back with a notice, not the profile form', async () => {
    const spy = mockCMS(LOADED, { body: { organisation: {} } })
    const page = await runOrganisationPage(upload('upload-logo', PNG()), env)

    expect(page).toEqual({ cookies: [], kind: 'redirect', location: '/account/organisation?notice=image_saved' })
    const [url, init] = spy.mock.calls[1]! as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/account/organisation/logo')
    expect((init.body as FormData).get('logo')).toBeInstanceOf(File)
    // The profile itself is not saved by an image post.
    expect(spy.mock.calls.filter(([target, request]) => String(target).endsWith('/account/organisation') && (request as RequestInit).method === 'POST')).toHaveLength(0)
  })

  it('removes an image, and shows both notices only from its own table', async () => {
    const spy = mockCMS(LOADED, { body: { organisation: {} } })
    expect(await runOrganisationPage(upload('remove-cover'), env)).toMatchObject({ location: '/account/organisation?notice=image_removed' })
    expect((spy.mock.calls[1]![1] as RequestInit).method).toBe('DELETE')

    mockCMS(LOADED)
    const shown = await runOrganisationPage(new Request(`${URL_}?notice=image_saved`, { headers: COOKIE }), env)
    expect(shown).toMatchObject({ error: 'image_saved', kind: 'ready' })
    expect(await runOrganisationPage(new Request(`${URL_}?notice=anything`, { headers: COOKIE }), env)).toMatchObject({ error: null })
  })

  it('gives the CMS’s reason for a refused file, asks for a file when there is none, and refuses another origin', async () => {
    mockCMS(LOADED, { body: { error: { code: 'invalid_organisation', problems: [{ field: 'logo', message: 'The logo is not a valid PNG image.' }] } }, status: 400 })
    expect(await runOrganisationPage(upload('upload-logo', PNG()), env)).toMatchObject({
      error: 'invalid_organisation',
      kind: 'ready',
      problems: [{ field: 'logo', message: 'The logo is not a valid PNG image.' }],
    })

    const spy = mockCMS(LOADED)
    expect(await runOrganisationPage(upload('upload-cover'), env)).toMatchObject({ problems: [{ field: 'cover', message: 'Choose an image to upload.' }] })
    expect(spy).toHaveBeenCalledTimes(1)

    expect((await runOrganisationPage(upload('upload-logo', PNG(), { ...COOKIE, origin: 'https://evil.example' }), env)).kind).toBe('forbidden')
  })
})
