import { describe, expect, it, vi } from 'vitest'

import { loadJobForm, saveJobForm, type JobFormClient } from './job-form'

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
