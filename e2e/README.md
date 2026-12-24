# e2e: the main journey (PJ-71)

One Playwright story through the real stack: employer sign-up (user + organisation, emailed code),
post a job, checkout on invoice, moderation, the job goes live, a seeker applies with a CV, the
employer sees it, an alert is confirmed, the digest runs, the unsubscribe link works, the job
expires. It also loads `/jobs` and one clean filter URL (`/jobs/hospitality`).

```bash
docker compose up -d                       # Postgres on :8900, or any local Postgres
cd e2e && npm ci && npx playwright install chromium
E2E_DATABASE_URL=postgres://orbit:orbit@localhost:8900/orbit_e2e npx playwright test
```

`scripts/stack.mjs` is Playwright's web server. It drops and rebuilds the database named in
`E2E_DATABASE_URL` (it must be local and end in `_e2e`), runs the migrations, seeds it
(`apps/cms/src/seed/e2e.ts`), then starts the CMS, the vwok site and a dev inbox. Logs are in
`e2e/.run/logs`. It writes `apps/cms/.dev.vars` and `apps/vwok/.dev.vars` for the run and puts
yours back afterwards.

- **Email** never leaves the machine. The CMS sends to `E2E_MAIL_CAPTURE_URL` (a test hook in
  `apps/cms/src/email-redirect.ts`, only runs when `ENVIRONMENT=e2e` and the URL is loopback); `scripts/mail-server.mjs`
  keeps the messages and the test reads codes and links from it.
- **Turnstile** uses Cloudflare's public always-pass test keys, which need `challenges.cloudflare.com`.
- **Digest**: the hourly task only runs at the digest hour, so the test runs the same
  `runAlertDigest` with the clock moved on (`apps/cms/src/seed/e2e-digest.ts`).
- **Expiry**: the job is moved to `expired` as the expiry task would. The scheduled expiry (PR #154)
  is not exercised.
- Set `E2E_CHROMIUM` to use an existing Chromium instead of Playwright's.
