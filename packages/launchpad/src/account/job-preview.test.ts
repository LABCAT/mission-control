import { describe, expect, it } from 'vitest'

import { jobDetailView, toJobDetail } from '../jobs/detail'
import { tenantJobPageSettings } from '../tenant/job-page-settings'
import type { SiteTenant } from '../tenant/types'
import { jobPreviewView, plainDescriptionHtml } from './job-preview'

const tenant: SiteTenant = { currency: 'VUV', currencyMinorUnits: 0, defaultLocale: 'en', name: 'Vanuatu Wok', slug: 'vwok', timezone: 'Pacific/Efate' }
const PATH = '/account/jobs/7/preview'

const job = {
  applyOnline: true,
  categories: [{ id: 1, name: 'Tourism' }],
  description: 'Roast the beans.\n\nOpen at <6am> & close late.',
  displayedSalary: 'VT 60,000',
  expiresAt: '2030-01-01T00:00:00.000Z',
  howToApply: 'Email us.',
  id: 7,
  jobDescriptionPdf: { filename: 'brief.pdf', url: 'https://cdn.example/brief.pdf' },
  jobType: { id: 3, name: 'Full time', slug: 'full-time' },
  location: [{ id: 2, name: 'Port Vila' }],
  organisation: { name: 'Brew', slug: 'brew' },
  slug: 'roaster',
  status: 'draft',
  title: 'Roaster',
}

describe('job preview @S-035', () => {
  it('is the public job layout’s own view, with the same detail the live page builds', () => {
    const view = jobPreviewView({ job, previewPath: PATH, tenant, toHtml: () => '' })!
    const live = jobDetailView({
      detail: toJobDetail(job as never, { descriptionHtml: plainDescriptionHtml(job.description) })!,
      settings: tenantJobPageSettings({}),
      status: 'live',
      tenant,
    })

    expect(view.detail).toEqual({ ...live.detail, url: PATH })
    expect(view.title).toBe(live.title)
    // The live page offers an Apply button; the preview has nowhere to send it.
    expect(live.applyMode).toBe('form')
    expect(view.applyMode).toBe('none')
    expect(view.detail).toMatchObject({
      categories: ['Tourism'],
      displayedSalary: 'VT 60,000',
      location: 'Port Vila',
      pdf: { filename: 'brief.pdf', url: 'https://cdn.example/brief.pdf' },
    })
    expect(view.expired).toBe(false)
  })

  it('has no live URL, no indexing, no structured data and no view count', () => {
    const view = jobPreviewView({ job, previewPath: PATH, tenant, toHtml: () => '' })!

    expect(view.detail.url).toBe(PATH)
    expect(view.detail.url).not.toContain('/jobs/roaster')
    expect(view.noindex).toBe(true)
    expect(view.jsonLd).toBeUndefined()
    expect(view.showViews).toBe(false)
    expect(view.similar).toEqual([])
  })

  it('shows a plain-text description as escaped paragraphs, and a rich one through the converter', () => {
    const plain = jobPreviewView({ job, previewPath: PATH, tenant, toHtml: () => 'unused' })!
    expect(plain.detail.descriptionHtml).toBe('<p>Roast the beans.</p><p>Open at &lt;6am&gt; &amp; close late.</p>')

    const rich = jobPreviewView({ job: { ...job, description: { root: { children: [] } } }, previewPath: PATH, tenant, toHtml: () => '<p>Rich</p>' })!
    expect(rich.detail.descriptionHtml).toBe('<p>Rich</p>')
  })

  it('cannot be built for a job nobody could be named on, and tolerates a draft with no slug yet', () => {
    expect(jobPreviewView({ job: { ...job, organisation: null, companyName: null }, previewPath: PATH, tenant, toHtml: () => '' })).toBeNull()
    expect(jobPreviewView({ job: { ...job, slug: null }, previewPath: PATH, tenant, toHtml: () => '' })?.detail.title).toBe('Roaster')
  })

  it('shows an expired job with the closed notice, as the public page does', () => {
    const view = jobPreviewView({ job: { ...job, status: 'expired' }, previewPath: PATH, tenant, toHtml: () => '' })!
    expect(view.expired).toBe(true)
    expect(view.noindex).toBe(true)
  })

  it('keeps the how-to-apply text, which is not a link, and drops the sign-in link too', () => {
    const howTo = jobPreviewView({ job: { ...job, applyOnline: false }, previewPath: PATH, tenant, toHtml: () => '' })!
    expect(howTo.applyMode).toBe('how-to')

    const signIn = jobPreviewView({ job, previewPath: PATH, tenant: { ...tenant, accountRequiredToApply: true }, toHtml: () => '' })!
    expect(signIn.applyMode).toBe('none')
  })
})
