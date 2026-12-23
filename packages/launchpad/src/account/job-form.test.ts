import { describe, expect, it, vi } from 'vitest'

import { loadJobForm, loadJobPreview, removeJobPdf, saveJobForm, uploadJobPdf, type JobFormClient } from './job-form'

const reply = (body: unknown, status = 200) => vi.fn(async () => Response.json(body, { status }))
const client = (fetch: JobFormClient['fetch']): JobFormClient => ({ cmsUrl: 'https://cms.example/', fetch, siteKey: 'sk', tenantSlug: 'vwok' })

describe('job form client @S-026', () => {
  it('creates a draft at /account/jobs with the bearer token and site key', async () => {
    const fetch = reply({ job: { id: 4, title: 'Chef' } }, 201)
    const result = await saveJobForm(client(fetch), 'tok', { title: 'Chef' } as never)

    expect(result).toMatchObject({ form: { id: 4, title: 'Chef' }, ok: true })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/account/jobs')
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-site-key': 'sk' })
  })

  it('reports field problems from the CMS and drops malformed ones', async () => {
    const fetch = reply({ error: { code: 'invalid_job', problems: [{ field: 'title', message: 'Required.' }, { nope: 1 }] } }, 400)

    expect(await saveJobForm(client(fetch), 'tok', { id: '4', title: '' } as never)).toEqual({
      code: 'invalid_job',
      ok: false,
      problems: [{ field: 'title', message: 'Required.' }],
    })
  })

  it('maps statuses to failures and never throws on a network error', async () => {
    expect(await loadJobForm(client(reply({}, 404)), 'tok', '4')).toEqual({ code: 'not_found', ok: false })
    expect(await loadJobForm(client(reply({}, 401)), 'tok', '4')).toEqual({ code: 'not_authenticated', ok: false })
    expect(await loadJobForm(client(vi.fn(async () => { throw new Error('down') })), 'tok', '4')).toEqual({ code: 'unavailable', ok: false })
  })

  it('does not send an unsafe id to the CMS', async () => {
    const fetch = reply({})

    expect(await loadJobForm(client(fetch), 'tok', '../x')).toEqual({ code: 'not_found', ok: false })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('job form client: live edit, PDF and preview @S-042 @S-034 @S-035', () => {
  it('reads the status and the PDF name, so the form knows a live job from a draft', async () => {
    const live = await loadJobForm(client(reply({ job: { id: 4, pdf: { filename: 'brief.pdf' }, status: 'published', title: 'Chef' } })), 'tok', '4')
    expect(live).toMatchObject({ form: { pdfName: 'brief.pdf', status: 'published' }, ok: true })

    const draft = await loadJobForm(client(reply({ job: { id: 4, title: 'Chef' } })), 'tok', '4')
    expect(draft).toMatchObject({ form: { pdfName: null, status: 'draft' }, ok: true })
  })

  it('never sends the status, the PDF or the file name back with a save @S-042', async () => {
    const fetch = reply({ job: { id: 4, status: 'published', title: 'Chef' } })
    await saveJobForm(client(fetch), 'tok', { id: '4', title: 'Chef' } as never)
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]

    expect(JSON.parse(init.body as string)).toEqual({ title: 'Chef' })
  })

  it('sends a PDF as multipart to the job’s own pdf route, with the token and site key @S-034', async () => {
    const fetch = reply({ job: { id: 4, pdf: { filename: 'brief.pdf' }, title: 'Chef' } })
    const file = new File(['%PDF-1.4'], 'brief.pdf', { type: 'application/pdf' })
    const result = await uploadJobPdf(client(fetch), 'tok', '4', file)

    expect(result).toMatchObject({ form: { pdfName: 'brief.pdf' }, ok: true })
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://cms.example/api/tenants/vwok/account/jobs/4/pdf')
    expect(init.method).toBe('POST')
    expect(init.body).toBeInstanceOf(FormData)
    expect((init.body as FormData).get('pdf')).toBeInstanceOf(File)
    // The runtime sets the multipart boundary: a fixed content type would break it.
    expect(init.headers).toMatchObject({ authorization: 'Bearer tok', 'x-site-key': 'sk' })
    expect(init.headers).not.toHaveProperty('content-type')
  })

  it('reports why a PDF was refused, and never calls the CMS for an unsafe id @S-034', async () => {
    const refused = reply({ error: { code: 'invalid_job', problems: [{ field: 'pdf', message: 'The PDF can be at most 10 MB.' }] } }, 400)
    expect(await uploadJobPdf(client(refused), 'tok', '4', new File(['x'], 'a.pdf'))).toEqual({
      code: 'invalid_job',
      message: 'The PDF can be at most 10 MB.',
      ok: false,
    })

    const fetch = reply({})
    expect(await uploadJobPdf(client(fetch), 'tok', '../x', new File(['x'], 'a.pdf'))).toMatchObject({ code: 'not_found', ok: false })
    expect(await removeJobPdf(client(fetch), 'tok', '../x')).toMatchObject({ code: 'not_found', ok: false })
    expect(await loadJobPreview(client(fetch), 'tok', '../x')).toEqual({ code: 'not_found', ok: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('removes a PDF with DELETE @S-034', async () => {
    const fetch = reply({ job: { id: 4, pdf: null, title: 'Chef' } })
    expect(await removeJobPdf(client(fetch), 'tok', '4')).toMatchObject({ form: { pdfName: null }, ok: true })
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('DELETE')
  })

  it('reads the preview from the CMS and maps a view-as block or a missing job @S-035', async () => {
    const fetch = reply({ job: { id: 4, title: 'Chef' } })
    expect(await loadJobPreview(client(fetch), 'tok', '4')).toEqual({ job: { id: 4, title: 'Chef' }, ok: true })
    expect((fetch.mock.calls[0] as unknown as [string, RequestInit])[0]).toBe('https://cms.example/api/tenants/vwok/account/jobs/4/preview')
    expect(await loadJobPreview(client(reply({}, 404)), 'tok', '4')).toEqual({ code: 'not_found', ok: false })
    expect(await saveJobForm(client(reply({ error: { code: 'view_as_blocked' } }, 403)), 'tok', { id: '4', title: 'x' } as never)).toMatchObject({ code: 'view_as_blocked' })
  })
})
