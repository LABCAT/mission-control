import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

import { expect, type Page } from '@playwright/test'

const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8')

/** The rule set Lighthouse's accessibility score is built from: WCAG 2.0 and 2.1, levels A and AA. */
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

type Violation = { help: string; id: string; impact?: null | string; nodes: { html: string; target: unknown[] }[] }

/**
 * Run axe-core on the page as it is now, in the real browser, so contrast and focus are judged on
 * real layout. The failure lists each rule, how serious it is and the elements it found.
 */
export const expectAccessible = async (page: Page, label: string): Promise<void> => {
  await page.evaluate(axeSource)
  const { violations } = (await page.evaluate(
    (tags) =>
      // @ts-expect-error -- `axe` is the global the injected script defines.
      axe.run(document, { runOnly: { type: 'tag', values: tags } }),
    TAGS,
  )) as { violations: Violation[] }

  const report = violations.map(
    (violation) =>
      `${violation.id} (${violation.impact ?? 'unknown'}): ${violation.help}\n` +
      violation.nodes.map((node) => `    ${node.target.join(' ')}  ${node.html.slice(0, 120)}`).join('\n'),
  )

  expect(report, `${label} has accessibility violations`).toEqual([])
}
