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

type FocusStop = {
  box: boolean
  indicator: boolean
  name: string
  order: null | number
  tag: string
  widget: boolean
}

/**
 * Tab through the page the way a keyboard user does (S-009): every stop must be visible, show a
 * focus indicator and have an accessible name, and focus must move forward through the document,
 * never back to an earlier control. Stops after the focus leaves the page or after 80 tabs.
 */
export const expectKeyboardOrder = async (page: Page, label: string): Promise<void> => {
  await page.evaluate(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    window.scrollTo(0, 0)
  })

  const stops: FocusStop[] = []
  let previous: null | number = null
  const problems: string[] = []

  for (let press = 0; press < 80; press += 1) {
    await page.keyboard.press('Tab')

    const stop = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null
      if (!element || element === document.body || element === document.documentElement) return null

      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      const name =
        element.getAttribute('aria-label')?.trim() ||
        (element.getAttribute('aria-labelledby')
          ?.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim() ?? '') ||
        (element as HTMLInputElement).labels?.[0]?.textContent?.trim() ||
        element.getAttribute('title')?.trim() ||
        (element as HTMLInputElement).value?.toString().trim() ||
        element.textContent?.trim() ||
        element.querySelector('img[alt]')?.getAttribute('alt')?.trim() ||
        ''
      const all = [...document.querySelectorAll('*')]

      return {
        box: rect.width > 0 && rect.height > 0,
        indicator:
          (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none',
        name,
        order: all.indexOf(element),
        tag: `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${
          element.className && typeof element.className === 'string' ? `.${element.className.trim().split(/\s+/).join('.')}` : ''
        } in ${element.parentElement?.tagName.toLowerCase() ?? 'nothing'}${element.parentElement?.className ? `.${String(element.parentElement.className).trim().split(/\s+/).join('.')}` : ''}`,
        // Cloudflare's Turnstile widget is third-party markup that takes focus once it loads.
        widget: element.closest('.lp-turnstile, .cf-turnstile, [data-turnstile-options]') !== null,
      }
    })

    if (!stop) break
    // Astro's dev toolbar is injected by `astro dev` only; it is not on the production page.
    if (stop.tag.startsWith('astro-dev-toolbar') || stop.widget) continue
    if (previous !== null && stop.order !== null && stop.order < previous) {
      problems.push(`${stop.tag} came after a later control: focus went backwards`)
    }
    if (!stop.box) problems.push(`${stop.tag} took focus but has no size`)
    if (!stop.indicator) problems.push(`${stop.tag} shows no focus indicator`)
    if (!stop.name) problems.push(`${stop.tag} has no accessible name`)
    previous = stop.order
    stops.push(stop)
  }

  expect(stops.length, `${label} has controls to tab to`).toBeGreaterThan(0)
  expect(problems, `${label} keyboard focus`).toEqual([])
}
