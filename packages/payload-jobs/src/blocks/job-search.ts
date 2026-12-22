import type { Block } from 'payload'

/**
 * The job search block (PJ-84): a keyword box that sends the visitor to the job listing. It
 * carries copy only; the form is a plain GET to `/jobs?q=`, drawn by the site.
 */
export const JOB_SEARCH_BLOCK = 'job-search'

export const jobSearchBlock: Block = {
  slug: JOB_SEARCH_BLOCK,
  interfaceName: 'JobSearchBlock',
  labels: { plural: 'Job searches', singular: 'Job search' },
  fields: [
    { name: 'heading', type: 'text' },
    { name: 'placeholder', type: 'text' },
    { name: 'submitLabel', type: 'text' },
  ],
}
