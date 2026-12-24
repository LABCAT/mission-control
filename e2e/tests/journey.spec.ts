import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'

import { bodyOf, codeIn, linkPathIn, waitForMail } from '../support/mail'
import { CMS_URL, DATABASE_URL, e2eRoot, readSeed, repoRoot } from '../support/stack'
import { turnstilePassed } from '../support/turnstile'

/**
 * PJ-71, the launch gate: the main journey through the real stack (Astro site, Payload CMS on
 * workerd, Postgres built by the migrations). One story, so the steps run in order and share
 * state; a failed step skips the rest, because every later step needs it.
 *
 * Email is read from the dev inbox (nothing is delivered); Turnstile uses Cloudflare's test keys.
 * Expiry is driven by moving the job to `expired` the way the hourly expiry task does; the
 * scheduled expiry itself (PR #154) is not exercised here.
 */
const run = Date.now().toString(36)
const employerEmail = `employer-${run}@example.com`
const seekerEmail = `seeker-${run}@example.com`
const organisation = `E2E Resort ${run}`
const jobTitle = `E2E Head Chef ${run}`
const seekerName = `Sam Seeker ${run}`

const state: { employer?: BrowserContext; lastPost?: string; jobId?: number | string; jobSlug?: string; startedAt: string } = {
  startedAt: new Date(Date.now() - 1000).toISOString(),
}

/** A staff session on the CMS, for what only staff do (approve a job) and for reading back facts. */
const staffHeaders = async (request: APIRequestContext): Promise<Record<string, string>> => {
  const seed = readSeed()
  const response = await request.post(`${CMS_URL}/api/users/login`, {
    data: { email: seed.staffEmail, password: seed.staffPassword },
  })
  expect(response.ok(), 'staff login').toBe(true)
  const { token } = (await response.json()) as { token: string }
  return { authorization: `JWT ${token}` }
}

const findJob = async (request: APIRequestContext) => {
  const headers = await staffHeaders(request)
  const response = await request.get(`${CMS_URL}/api/jobs`, {
    headers,
    params: { depth: '0', limit: '1', 'where[title][equals]': jobTitle },
  })
  expect(response.ok(), 'job lookup').toBe(true)
  const { docs } = (await response.json()) as { docs: { id: number | string; slug: string; status: string }[] }
  return docs[0]
}

/** Wait for a form post to land on `url`; when it does not, fail with the page's own error text. */
const expectPageOrReason = async (page: Page, url: RegExp): Promise<void> => {
  try {
    await page.waitForURL(url, { timeout: 20_000 })
  } catch {
    const reasons = await page.locator('[role="alert"]').allInnerTexts()
    throw new Error(`Expected ${url} but stayed on ${page.url()}. The page said: ${reasons.join(' | ') || '(no alert)'}. Last form post: ${state.lastPost ?? 'none'}`)
  }
}

test.describe.configure({ mode: 'serial' })

test.describe('the main journey', () => {
  test.afterAll(async () => {
    await state.employer?.close()
  })

  test('the job listing loads with its job alert form @S-373', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const response = await page.goto('/jobs')
    expect(response?.status()).toBe(200)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(errors).toEqual([])
  })

  test('a visitor subscribes to a job alert and confirms it @S-085 @S-373', async ({ page, request }) => {
    // The "Get these jobs by email" form on the public listing, submitted through the page.
    await page.goto('/jobs')
    const form = page.locator('section.lp-alert-signup form')
    await form.locator('input[name="email"]').fill(seekerEmail)
    await turnstilePassed(page)
    await form.getByRole('button', { name: 'Create alert' }).click()
    await expect(page).toHaveURL(/\/alerts\//)

    const mail = await waitForMail(request, { after: state.startedAt, subject: /confirm/i, to: seekerEmail })
    await page.goto(linkPathIn(mail, '/alerts/confirm/'))
    // A GET only shows the button: a mail scanner opening the link must not confirm it.
    await page.getByRole('button', { name: 'Confirm job alert' }).click()
    await expect(page.getByRole('heading', { name: 'Job alert confirmed' })).toBeVisible()
  })

  test('an employer signs up with an organisation and signs in with an emailed code @S-025', async ({ browser, request }) => {
    state.employer = await browser.newContext()
    const page = await state.employer.newPage()

    await page.goto('/employer/sign-up')
    await page.locator('input[name="organisationName"]').fill(organisation)
    await page.locator('input[name="firstName"]').fill('Erin')
    await page.locator('input[name="lastName"]').fill('Employer')
    await page.locator('input[name="email"]').fill(employerEmail)
    await turnstilePassed(page)
    await page.getByRole('button', { name: 'Create account and send code' }).click()

    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
    const mail = await waitForMail(request, { after: state.startedAt, to: employerEmail })
    await page.locator('input[name="code"]').fill(codeIn(mail))
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()

    await expect(page).toHaveURL(/\/account(\?|\/|$)/)
    await expect(page.getByRole('link', { name: /sign out/i }).or(page.getByRole('button', { name: /sign out/i })).first()).toBeVisible()
  })

  test('the employer posts a job and checks out on invoice @S-039 @S-094', async () => {
    const page = await (state.employer as BrowserContext).newPage()
    await page.goto('/account/jobs/new')
    await page.locator('input[name="title"]').fill(jobTitle)
    await page.locator('select[name="jobType"]').selectOption({ label: 'Full time' })
    await page.locator('select[name="categories"]').selectOption({ label: 'Hospitality' })
    const place = await page.locator('select[name="location"] option', { hasText: 'Port Vila' }).first().getAttribute('value')
    await page.locator('select[name="location"]').selectOption(place as string)
    // Step 1 of 2 saves the draft and opens step 2 for the details.
    const posted = page.waitForResponse((response) => response.request().method() === 'POST')
    await page.getByRole('button', { name: 'Save and continue' }).click()
    state.lastPost = `${(await posted).status()} ${(await posted).url()}`
    await expectPageOrReason(page, /\/account\/jobs\/[^/]+\/edit/)
    await page.locator('textarea[name="description"]').fill('Lead our kitchen team at a beachfront resort.')
    await page.locator('input[name="applicationsRecipient"]').fill(employerEmail)
    await page.getByRole('button', { name: 'Save and choose a plan' }).click()

    // Then the employer picks a plan and places the order (an invoice).
    await expectPageOrReason(page, /\/account\/checkout\/plan\?job=/)
    await page.getByRole('link', { name: /Choose Regular listing/ }).first().click()
    await page.getByRole('button', { name: 'Place order' }).click()
    await expect(page).toHaveURL(/notice=checkout/)
    await page.close()
  })

  test('the order is invoiced and the new employer\'s job waits for moderation @S-041 @S-094', async ({ page, request }) => {
    const job = await findJob(request)
    expect(job, 'the job exists').toBeTruthy()
    state.jobId = job.id
    state.jobSlug = job.slug
    expect(job.status).toBe('pending')

    const headers = await staffHeaders(request)
    const orders = await request.get(`${CMS_URL}/api/orders`, {
      headers,
      params: { depth: '0', limit: '5', 'where[jobs][in]': String(job.id) },
    })
    expect(orders.ok(), 'order lookup').toBe(true)
    const { docs } = (await orders.json()) as { docs: { paymentMethod: string; status: string }[] }
    expect(docs.map((order) => [order.paymentMethod, order.status])).toEqual([['invoice', 'invoiced']])

    // Not public while it waits.
    expect((await page.request.get(`/jobs/${job.slug}`)).status()).toBe(404)
  })

  test('a site manager rejects it with a reason, the employer sees why and submits it again @S-116', async ({ page, request }) => {
    const reason = `Please add a salary range ${run}`
    const headers = await staffHeaders(request)

    // A reason is required.
    const refused = await request.post(`${CMS_URL}/api/jobs/${state.jobId}/reject`, { data: { reason: '  ' }, headers })
    expect(refused.status()).toBe(400)

    // In the admin, the Reject button shows beside Approve on a pending job and takes the reason.
    const seed = readSeed()
    await page.goto(`${CMS_URL}/admin/login`, { timeout: 90_000 })
    // The admin compiles on first load, so the first waits are generous.
    await page.locator('input[name="email"]').fill(seed.staffEmail, { timeout: 90_000 })
    await page.locator('input[type="password"]').first().fill(seed.staffPassword)
    await page.locator('form button[type="submit"]').click()
    await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 90_000 })
    await page.goto(`${CMS_URL}/admin/collections/jobs/${state.jobId}`)
    await expect(page.getByRole('button', { name: 'Approve and publish' })).toBeVisible({ timeout: 90_000 })
    await page.getByRole('button', { name: 'Reject', exact: true }).click()
    await page.getByLabel('Reason shown to the employer').fill(reason)
    await page.getByRole('button', { name: 'Reject job' }).click()
    await expect.poll(async () => (await findJob(request))?.status, { timeout: 20_000 }).toBe('draft')
    expect((await page.request.get(`/jobs/${state.jobSlug}`)).status()).toBe(404)

    // The employer's dashboard shows the reason.
    const employer = await (state.employer as BrowserContext).newPage()
    await employer.goto('/account')
    await expect(employer.getByText(reason)).toBeVisible()

    // Submitting it again goes back to moderation and the reason is gone.
    await employer.getByRole('link', { name: `Pay for: ${jobTitle}` }).or(employer.getByRole('button', { name: `Pay for: ${jobTitle}` })).first().click()
    await employer.getByRole('button', { name: 'Place order' }).click()
    await expect(employer).toHaveURL(/notice=checkout/)
    await expect(employer.getByText(reason)).toHaveCount(0)
    expect((await findJob(request))?.status).toBe('pending')
    await employer.close()
  })

  test('a site manager approves it and the job goes live @S-116 @S-015', async ({ page, request }) => {
    const headers = await staffHeaders(request)
    const approved = await request.post(`${CMS_URL}/api/jobs/${state.jobId}/approve`, { headers })
    expect(approved.ok(), 'approve').toBe(true)
    expect(((await approved.json()) as { status: string }).status).toBe('published')

    await page.goto(`/jobs/${state.jobSlug}`)
    await expect(page.getByRole('heading', { level: 1, name: jobTitle })).toBeVisible()

    // The listing, and one clean filter URL, show it.
    // Listing pages are edge-cached for five minutes per URL under purge tags, and nothing in the
    // repo purges them on publish (reported on PR #176). /jobs was cached empty by the first test,
    // and a query string is redirected back to it, so the first visit to a clean filter URL after
    // publish is the fresh listing this test can check.
    const clean = await page.goto('/jobs/hospitality')
    expect(clean?.status()).toBe(200)
    expect(new URL(page.url()).pathname).toBe('/jobs/hospitality')
    await expect(page.getByText(jobTitle).first()).toBeVisible()
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/jobs\/hospitality\/?$/)
  })

  test('a job seeker applies with a CV @S-050 @S-051 @S-367', async ({ page, request }) => {
    await page.goto(`/jobs/${state.jobSlug}/apply`)
    await page.locator('input[name="name"]').fill(seekerName)
    await page.locator('input[name="email"]').fill(seekerEmail)
    await page.locator('textarea[name="message"]').fill('I have ten years in resort kitchens.')
    await page.locator('input[name="cv"]').setInputFiles(join(e2eRoot, 'fixtures', 'cv.pdf'))
    await page.locator('input[name="consent"]').check()
    await turnstilePassed(page)
    await page.locator('form:has(input[name="cv"]) button[type="submit"]').click()
    await expect(page.getByText('Your application was sent')).toBeVisible()

    // The employer gets the application (to the address on the job), the seeker a copy.
    await waitForMail(request, { after: state.startedAt, to: employerEmail, subject: /applic/i })
    await waitForMail(request, { after: state.startedAt, to: seekerEmail, subject: /applic/i })
  })

  test('the employer sees the application @S-052', async () => {
    const page = await (state.employer as BrowserContext).newPage()
    await page.goto(`/account/job-applications?job=${state.jobId}`)
    await expect(page.getByText(seekerName)).toBeVisible()
    await expect(page.getByText(seekerEmail)).toBeVisible()
    await page.close()
  })

  test('the digest emails the alert, and its unsubscribe link works @S-088 @S-087', async ({ page, request }) => {
    const before = new Date().toISOString()
    // The hourly task only runs at the digest hour and queues for the next tick, so a test runs
    // the same digest function directly with the clock moved on.
    const output = execFileSync('pnpm', ['--filter', 'cms', 'exec', 'payload', 'run', 'src/seed/e2e-digest.ts'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL,
        E2E_MAIL_CAPTURE_URL: 'http://127.0.0.1:8925/emails',
        E2E_SEED_CONFIRM: '1',
        EMAIL_REDIRECT_TO: 'inbox@e2e.invalid',
        ENVIRONMENT: 'e2e',
        NODE_OPTIONS: '--no-deprecation',
        PAYLOAD_SECRET: 'e2e-throwaway-secret-not-for-anything-real',
      },
    })
    const results = JSON.parse(/E2E_DIGEST (.*)/.exec(output)?.[1] ?? '[]') as { emailsSent: number }[]
    expect(results.reduce((sum, result) => sum + result.emailsSent, 0), `digest output: ${output.slice(-500)}`).toBeGreaterThanOrEqual(1)

    const mail = await waitForMail(request, { after: before, to: seekerEmail })
    expect(bodyOf(mail)).toContain(jobTitle)
    await page.goto(linkPathIn(mail, '/alerts/unsubscribe/'))
    await page.getByRole('button', { name: 'Unsubscribe' }).click()
    await expect(page.getByRole('heading', { name: 'Unsubscribed' })).toBeVisible()
  })

  test('an expired job stays readable, is closed to applications and leaves the listing @S-054 @S-021 @S-282', async ({ page, request }) => {
    const headers = await staffHeaders(request)
    const expired = await request.patch(`${CMS_URL}/api/jobs/${state.jobId}`, { data: { status: 'expired' }, headers })
    expect(expired.ok(), 'expire').toBe(true)

    const job = await page.goto(`/jobs/${state.jobSlug}`)
    expect(job?.status()).toBe(200)
    await expect(page.getByText('No longer accepting applications')).toBeVisible()
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)

    await page.goto(`/jobs/${state.jobSlug}/apply`)
    await expect(page.getByText('no longer accepting applications')).toBeVisible()

    // /jobs/full-time has not been requested before this point, so it is not a stale copy.
    await page.goto('/jobs/full-time')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.getByText(jobTitle)).toHaveCount(0)
  })
})
