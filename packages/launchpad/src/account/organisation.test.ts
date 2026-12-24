import { describe, expect, it, vi } from 'vitest'

import { EMPTY_ORGANISATION_FORM, loadOrganisation, removeOrganisationImage, saveOrganisation, uploadOrganisationImage, type JobFormClient } from './index'

const client = (response: { body?: unknown; status?: number }, spy = vi.fn()): JobFormClient => ({
  cmsUrl: 'https://cms.example/',
  fetch: (async (...args: unknown[]) => {
    spy(...args)

    return Response.json(response.body ?? {}, { status: response.status ?? 200 })
  }) as typeof fetch,
  siteKey: 'sk_test',
  tenantSlug: 'vwok',
})

describe('organisation client @S-059', () => {
  it('reads the profile from the session’s own endpoint, with blanks for what is missing', async () => {
    const spy = vi.fn()
    const result = await loadOrganisation(client({ body: { organisation: { billingEmail: 'a@b.test', name: 'Brew', page: 'live', slug: 'brew' } } }, spy), 'jwt')

    expect(result).toMatchObject({ ok: true, organisation: { form: { about: '', billingEmail: 'a@b.test', name: 'Brew' }, page: 'live', slug: 'brew' } })
    const [url, init] = spy.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/account/organisation')
    expect(init.headers).toMatchObject({ authorization: 'Bearer jwt', 'x-site-key': 'sk_test' })
  })

  it('names a refusal a person can act on, and calls the rest unavailable', async () => {
    expect(await loadOrganisation(client({ status: 401 }), 't')).toEqual({ code: 'not_authenticated', ok: false })
    expect(await loadOrganisation(client({ status: 403 }), 't')).toEqual({ code: 'forbidden', ok: false })
    expect(await loadOrganisation(client({ status: 500 }), 't')).toEqual({ code: 'unavailable', ok: false })
    expect(await loadOrganisation(client({ body: { organisation: null } }), 't')).toEqual({ code: 'unavailable', ok: false })
  })

  it('posts the socials flat, as the endpoint reads them', async () => {
    const spy = vi.fn()
    const result = await saveOrganisation(client({ body: { organisation: {} } }, spy), 't', {
      ...EMPTY_ORGANISATION_FORM,
      name: 'Brew',
      requestPublicPage: true,
      socials: { ...EMPTY_ORGANISATION_FORM.socials, x: 'https://x.com/brew' },
    })

    expect(result).toEqual({ ok: true })
    expect(JSON.parse((spy.mock.calls[0]![1] as RequestInit).body as string)).toMatchObject({ name: 'Brew', requestPublicPage: true, x: 'https://x.com/brew' })
  })

  it('returns the field problems of a refused form and the view-as block @S-068', async () => {
    const refused = await saveOrganisation(
      client({ body: { error: { code: 'invalid_organisation', problems: [{ field: 'billingEmail', message: 'Enter a valid email address.' }] } }, status: 400 }),
      't',
      EMPTY_ORGANISATION_FORM,
    )
    expect(refused).toEqual({ code: 'invalid_organisation', ok: false, problems: [{ field: 'billingEmail', message: 'Enter a valid email address.' }] })

    expect(await saveOrganisation(client({ body: { error: { code: 'view_as_blocked' } }, status: 403 }), 't', EMPTY_ORGANISATION_FORM)).toMatchObject({ code: 'view_as_blocked', ok: false })
  })

  it('reads the logo and cover the CMS shows, and nothing else of them', async () => {
    const result = await loadOrganisation(
      client({ body: { organisation: { cover: null, logo: { alt: 'Brew logo', filename: 'x.png', url: '/api/media/file/x.png' }, name: 'Brew' } } }),
      't',
    )

    expect(result).toMatchObject({ ok: true, organisation: { images: { cover: null, logo: { alt: 'Brew logo', url: '/api/media/file/x.png' } } } })
    expect(JSON.stringify(result)).not.toContain('filename')
  })

  it('sends the file as multipart to the organisation’s own logo or cover endpoint @S-059', async () => {
    const spy = vi.fn()
    const file = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' })
    expect(await uploadOrganisationImage(client({ body: { organisation: {} } }, spy), 'jwt', 'logo', file)).toEqual({ ok: true })

    const [url, init] = spy.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/account/organisation/logo')
    expect(init.method).toBe('POST')
    expect(init.body).toBeInstanceOf(FormData)
    expect((init.body as FormData).get('logo')).toBeInstanceOf(File)
    expect(init.headers).not.toHaveProperty('content-type')

    await removeOrganisationImage(client({ body: { organisation: {} } }, spy), 'jwt', 'cover')
    expect((spy.mock.calls[1]![1] as RequestInit).method).toBe('DELETE')
    expect(spy.mock.calls[1]![0]).toBe('https://cms.example/api/tenants/vwok/account/organisation/cover')
  })

  it('gives back the CMS’s reason for a refused image @S-059', async () => {
    const refused = await uploadOrganisationImage(
      client({ body: { error: { code: 'invalid_organisation', problems: [{ field: 'logo', message: 'The logo must be a PNG, JPEG or WebP image.' }] } }, status: 400 }),
      't',
      'logo',
      new File(['x'], 'logo.svg'),
    )
    expect(refused).toEqual({ code: 'invalid_organisation', ok: false, problems: [{ field: 'logo', message: 'The logo must be a PNG, JPEG or WebP image.' }] })
  })
})
