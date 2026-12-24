import type { Locator, Page } from '@playwright/test'
import { expect } from '@playwright/test'

/**
 * The widget runs with Cloudflare's always-pass test site key: it needs a moment to fetch its
 * script and fill the hidden field. Submitting before that fails the CMS check, so wait for it.
 */
export const turnstilePassed = async (scope: Page | Locator): Promise<void> => {
  await expect(scope.locator('input[name="cf-turnstile-response"]').first()).not.toHaveValue('', { timeout: 45_000 })
}
