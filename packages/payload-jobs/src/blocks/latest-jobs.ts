import type { Block } from 'payload'

/**
 * The latest-jobs block (PJ-39). It puts the board's newest jobs on a page, featured jobs first.
 * The block only carries editorial settings: the jobs are read at render time through the site
 * key, so the block cannot show a draft or an expired job.
 */
export const LATEST_JOBS_BLOCK = 'latest-jobs'

export const latestJobsBlock: Block = {
  slug: LATEST_JOBS_BLOCK,
  interfaceName: 'LatestJobsBlock',
  labels: { plural: 'Latest jobs', singular: 'Latest jobs' },
  fields: [
    { name: 'heading', type: 'text' },
    {
      name: 'limit',
      type: 'number',
      admin: { description: 'How many jobs to show (1 to 50). Blank shows 10.' },
      max: 50,
      min: 1,
    },
    {
      name: 'rssLink',
      type: 'checkbox',
      defaultValue: true,
      label: 'Link the jobs feed',
    },
    { name: 'rssLabel', type: 'text' },
    {
      name: 'emptyLabel',
      type: 'text',
      admin: { description: 'Shown when there are no live jobs.' },
    },
  ],
}
