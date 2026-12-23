import { jobDetailView, toJobDetail, type DetailJob, type JobDetailView } from '../jobs/detail'
import { tenantJobPageSettings } from '../tenant/job-page-settings'
import type { SiteTenant } from '../tenant/types'
import type { TenantJobPageSource } from '../tenant/job-page-settings'

/**
 * The employer's preview of a job (S-035): the same view the public job page is built from
 * (`toJobDetail` and `jobDetailView`), so the layout is the real one, with what makes a page
 * public taken out: its URL is the private preview path, search engines are told to skip it,
 * and it carries no `JobPosting` and no view count. Pure, so it is tested without a server.
 */

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A plain-text description (a site with no rich editor) as paragraphs; Lexical goes through `lexicalToHtml`. */
export const plainDescriptionHtml = (text: string): string =>
  text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('')

export type JobPreviewInput = {
  /** The CMS's preview answer (`GET /account/jobs/:id/preview`). */
  job: Record<string, any>
  /** The private path of the preview page. It stands in for the job's public URL. */
  previewPath: string
  tenant: SiteTenant & TenantJobPageSource
  /** Converts the rich-text description to HTML (the site passes the CMS editor's converter). */
  toHtml: (description: unknown) => string
}

export const jobPreviewView = ({ job, previewPath, tenant, toHtml }: JobPreviewInput): JobDetailView | null => {
  const description = typeof job.description === 'string' ? plainDescriptionHtml(job.description) : toHtml(job.description)
  // A draft always has a slug (made from the title); the stand-in only covers a job that has none yet.
  const detail = toJobDetail({ ...(job as DetailJob), slug: job.slug || 'preview' }, { descriptionHtml: description })
  if (!detail) return null

  const view = jobDetailView({
    applyOnline: job.applyOnline !== false,
    detail: { ...detail, url: previewPath },
    settings: tenantJobPageSettings(tenant),
    status: job.status === 'expired' ? 'expired' : 'live',
    tenant,
  })

  // No Apply button or sign-in link: there is nothing to apply to, and the only page to go to is this one.
  // The "how to apply" text is not a link, so it stays.
  const applyMode = view.applyMode === 'form' || view.applyMode === 'sign-in' ? 'none' : view.applyMode

  return { ...view, applyMode, jsonLd: undefined, noindex: true, showViews: false }
}
