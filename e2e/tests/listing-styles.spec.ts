import { expect, test } from '@playwright/test'

/**
 * PJ-141: the job listing was drawn through Astro's container, which carries no stylesheet, so
 * production `/jobs` showed browser defaults and the alert form's honeypot field in plain sight
 * while every other test passed. This looks at the page the way a visitor does.
 */
test.describe('the job listing is styled @S-373 @S-012', () => {
  for (const path of ['/jobs', '/jobs/hospitality']) {
    test(`${path} has its stylesheet and keeps the honeypot out of sight`, async ({ page }) => {
      await page.goto(path)
      const heading = page.getByRole('heading', { level: 1 })
      await expect(heading).toBeVisible()

      // Browser-default headings are Times; the theme sets its own face.
      const family = await heading.evaluate((element) => getComputedStyle(element).fontFamily)
      expect(family).not.toMatch(/^"?Times/i)

      // The trap's wrapper is collapsed by the theme; unstyled it is a labelled field in the form.
      const trap = page.locator('section.lp-alert-signup .lp-alert-signup__trap')
      await expect(trap).toHaveCount(1)
      const box = await trap.evaluate((element) => element.getBoundingClientRect().width)
      expect(box).toBeLessThanOrEqual(1)
    })
  }
})
