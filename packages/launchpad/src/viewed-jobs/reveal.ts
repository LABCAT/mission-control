import { has } from './index'

/**
 * Show the "Viewed" pill on every card whose job this browser has opened. The server draws the
 * pill hidden but with its box reserved, so revealing it moves nothing.
 */
export const revealViewedLabels = (root: ParentNode = document): void => {
  for (const card of root.querySelectorAll<HTMLElement>('[data-job-id]')) {
    const jobId = card.dataset.jobId
    if (!jobId || !has(jobId)) continue

    const label = card.querySelector<HTMLElement>('[data-viewed-label]')
    if (!label) continue
    label.classList.add('lp-job__viewed--shown')
    label.removeAttribute('aria-hidden')
  }
}
