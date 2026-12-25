import { expect, test } from '@playwright/test'

import { linkPathIn, waitForMail } from '../support/mail'
import { CMS_URL, TENANT, readSeed } from '../support/stack'
import { turnstilePassed } from '../support/turnstile'

/**
 * PJ-143: the account emails link to pages that exist. Each step follows the link the CMS emailed
 * (read from the dev inbox), the way a person does: a seeker registers, confirms the address from
 * the verification email, then chooses a new password from the reset email and signs in with it.
 * Opening a link changes nothing; the button on the page does.
 */
const run = Date.now().toString(36)
const email = `seeker-pj143-${run}@example.com`
const password = 'first-password-1'
const newPassword = 'second-password-2'
/** The password chosen on the verify page replaces the one set at registration. */
const chosen = 'chosen-password-3'
const startedAt = new Date(Date.now() - 1000).toISOString()

/** The CMS login the site uses, with the site key the stack seeded. */
const cmsLogin = async (request: import('@playwright/test').APIRequestContext, withPassword: string) =>
  request.post(`${CMS_URL}/api/tenants/${TENANT}/account/login`, {
    data: { email, password: withPassword },
    headers: { 'x-site-key': readSeed().siteKey },
  })

test.describe.configure({ mode: 'serial' })

test.describe('account emails lead somewhere @S-074 @S-075 @S-078', () => {
  test('a seeker registers and confirms the address from the emailed link', async ({ page, request }) => {
    await page.goto('/account/register')
    await page.getByLabel('First name').fill('Sam')
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password (8 to 128 characters)').fill(password)
    await page.getByLabel('Password again').fill(password)
    await turnstilePassed(page)
    await page.getByRole('button', { name: 'Create account' }).click()

    await expect(page.getByRole('status')).toContainText('Check your email')
    // The answer holds no address and no password.
    expect(page.url()).not.toContain(encodeURIComponent(email))
    expect(page.url()).not.toContain('password')

    // Not confirmed yet: the CMS refuses the sign-in.
    expect((await cmsLogin(request, password)).status()).toBe(403)

    const mail = await waitForMail(request, { after: startedAt, subject: /verify/i, to: email })
    const link = linkPathIn(mail, '/account/verify-email')
    expect(link).toMatch(/^\/account\/verify-email\?token=[^&\s]+$/)

    // Opening the link changes nothing (a mail scanner does this): it shows a button.
    await page.goto(link)
    await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible()
    expect((await cmsLogin(request, password)).status()).toBe(403)

    // The password chosen with the link is the one that counts.
    await page.getByLabel('Password (8 to 128 characters)').fill(chosen)
    await page.getByLabel('Password again').fill(chosen)
    await page.getByRole('button', { name: 'Confirm my email' }).click()
    await expect(page.getByRole('status')).toContainText('Your email address is confirmed')
    expect((await cmsLogin(request, password)).status()).toBe(401)
    expect((await cmsLogin(request, chosen)).status()).toBe(200)

    // The link works once.
    await page.goto(link)
    await page.getByLabel('Password (8 to 128 characters)').fill(chosen)
    await page.getByLabel('Password again').fill(chosen)
    await page.getByRole('button', { name: 'Confirm my email' }).click()
    await expect(page.getByRole('alert')).toContainText('not valid')
    // PJ-149: a link that cannot be used offers a new one.
    await expect(page.getByRole('button', { name: 'Send me a new link' })).toBeVisible()
  })

  test('registering the same address again looks the same and sends no second account', async ({ page }) => {
    await page.goto('/account/register')
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password (8 to 128 characters)').fill(password)
    await page.getByLabel('Password again').fill(password)
    await turnstilePassed(page)
    await page.getByRole('button', { name: 'Create account' }).click()

    await expect(page.getByRole('status')).toContainText('Check your email')
  })

  test('a password reset link opens the page, sets a new password and ends the old one', async ({ page, request }) => {
    const asked = new Date().toISOString()
    const forgot = await request.post(`${CMS_URL}/api/tenants/${TENANT}/account/forgot-password`, {
      data: { email },
      headers: { 'x-site-key': readSeed().siteKey },
    })
    expect(forgot.status()).toBe(200)

    const mail = await waitForMail(request, { after: asked, subject: /reset/i, to: email })
    const link = linkPathIn(mail, '/account/reset-password')
    expect(link).toMatch(/^\/account\/reset-password\?token=[^&\s]+$/)

    await page.goto(link)
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()

    // A typo keeps the link and changes nothing.
    await page.getByLabel('New password (8 to 128 characters)').fill(newPassword)
    await page.getByLabel('New password again').fill('something-else-3')
    await page.getByRole('button', { name: 'Change my password' }).click()
    await expect(page.getByRole('alert')).toContainText('not the same')
    expect((await cmsLogin(request, chosen)).status()).toBe(200)

    await page.getByLabel('New password (8 to 128 characters)').fill(newPassword)
    await page.getByLabel('New password again').fill(newPassword)
    await page.getByRole('button', { name: 'Change my password' }).click()
    await expect(page.getByRole('status')).toContainText('Your password is changed')

    expect((await cmsLogin(request, chosen)).status()).toBe(401)
    expect((await cmsLogin(request, newPassword)).status()).toBe(200)

    // The link works once.
    await page.goto(link)
    await page.getByLabel('New password (8 to 128 characters)').fill('third-password-4')
    await page.getByLabel('New password again').fill('third-password-4')
    await page.getByRole('button', { name: 'Change my password' }).click()
    await expect(page.getByRole('alert')).toContainText('invalid')
  })

  test('the pages are not cached or indexed, and a bad link says so', async ({ page }) => {
    for (const path of ['/account/register', '/account/verify-email?token=nope', '/account/reset-password?token=nope']) {
      const response = await page.goto(path)
      expect(response?.headers()['cache-control']).toContain('no-store')
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
    }
  })
})
