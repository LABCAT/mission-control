import { expect, test, type BrowserContext, type Page } from '@playwright/test'

import { expectAccessible, expectKeyboardOrder } from '../support/a11y'
import { CMS_URL, TENANT, readSeed } from '../support/stack'

/**
 * S-009: the pages a visitor, a seeker and an employer use after Lighthouse's public pages
 * (home, a job, the listing) are also accessible: the job alert form, employer sign-up and
 * sign-in, and every account page an employer opens. axe-core runs on the real page in Chromium
 * against WCAG 2.0 and 2.1 A and AA.
 *
 * Signing in goes through the CMS login rather than the emailed code, so the check needs no
 * Turnstile and no inbox: the session cookie is the same token the code exchange would set.
 */
const run = Date.now().toString(36)

/** The pages a signed-out visitor reaches. */
const PUBLIC_PAGES: [string, string][] = [
  ['/jobs', 'the job listing with its alert form'],
  ['/alerts/subscribe', 'the job alert form'],
  ['/employer/sign-up', 'employer sign-up'],
  ['/account/sign-in', 'sign in'],
]

/** The pages of an employer's account. */
const EMPLOYER_PAGES: [string, string][] = [
  ['/account', 'the account overview'],
  ['/account?tab=jobs', 'the employer job list'],
  ['/account?tab=history', 'the organisation history'],
  ['/account/jobs/new', 'the job form'],
  ['/account/organisation', 'the organisation profile'],
  ['/account/team', 'the team page'],
  ['/account/job-applications', 'applications to the employer’s jobs'],
  ['/account/saved', 'saved jobs'],
  ['/account/applications', 'the seeker’s own applications'],
  ['/account/profile', 'the account profile'],
]

test.describe('accessibility of account, employer and alert pages @S-009', () => {
  let employer: BrowserContext

  test.beforeAll(async ({ browser, request }) => {
    const seed = readSeed()
    const login = await request.post(`${CMS_URL}/api/users/login`, {
      data: { email: seed.staffEmail, password: seed.staffPassword },
    })
    expect(login.ok(), 'staff login').toBe(true)
    const staff = { authorization: `JWT ${((await login.json()) as { token: string }).token}` }

    const organisation = await request.post(`${CMS_URL}/api/organisations`, {
      data: { name: `A11y Org ${run}`, slug: `a11y-org-${run}`, tenant: seed.tenantId, type: 'employer' },
      headers: staff,
    })
    expect(organisation.ok(), 'organisation').toBe(true)
    const organisationID = ((await organisation.json()) as { doc: { id: number } }).doc.id

    const email = `a11y-${run}@example.com`
    const password = `a11y-${run}-password`
    const user = await request.post(`${CMS_URL}/api/users`, {
      data: {
        _verified: true,
        email,
        firstName: 'Ada',
        lastName: 'Eleven',
        organisation: organisationID,
        organisationRole: 'owner',
        password,
        role: 'user',
        tenants: [{ role: 'employer', tenant: seed.tenantId }],
      },
      headers: staff,
    })
    expect(user.ok(), 'employer user').toBe(true)

    // The site's own login (Payload's /api/users/login refuses site accounts, PJ-150), which also
    // gives the tenant-scoped session the cookie carries.
    const session = await request.post(`${CMS_URL}/api/tenants/${TENANT}/account/login`, {
      data: { email, password },
      headers: { 'x-site-key': seed.siteKey },
    })
    expect(session.ok(), 'employer login').toBe(true)
    const { token } = (await session.json()) as { token: string }

    employer = await browser.newContext()
    await employer.addCookies([{ httpOnly: true, name: 'mc_session', sameSite: 'Lax', url: 'http://localhost:4321', value: token }])
  })

  test.afterAll(async () => {
    await employer?.close()
  })

  const visit = async (page: Page, path: string) => {
    const response = await page.goto(path)
    expect(response?.status(), path).toBe(200)
    await expect(page.locator('main, [role="main"]').first()).toBeVisible()
  }

  for (const [path, label] of PUBLIC_PAGES) {
    test(`${label} is accessible @S-009 @S-373`, async ({ page }) => {
      await visit(page, path)
      await expectAccessible(page, path)
      await expectKeyboardOrder(page, path)
    })
  }

  for (const [path, label] of EMPLOYER_PAGES) {
    test(`${label} is accessible when signed in @S-009`, async () => {
      const page = await employer.newPage()
      try {
        await visit(page, path)
        // A signed-out visitor is sent to sign in; the cookie must have been taken.
        expect(new URL(page.url()).pathname, `${path} kept the session`).not.toBe('/account/sign-in')
        await expectAccessible(page, path)
        await expectKeyboardOrder(page, path)
      } finally {
        await page.close()
      }
    })
  }
})
