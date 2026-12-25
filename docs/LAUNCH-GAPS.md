# Launch gaps: what is really missing from the 97 "planned" stories

Audit of `docs/features/catalogue.yaml`, first against `main` at `9999609` (22 Dec 2026) and refreshed on 23 Dec 2026 against `main` at `94d9b95`. Merged since the first pass: #166, #168..#175, #178, #179 and #182 (job form, listing and filters, applications screen, organisation account, disposable email, description search, featured/banner/recently viewed, job preview/edit/PDF). Open and counted as not done: #176 (e2e), #177 (alert form), #154 and #121 (expiry, cache). Read from the code and tests only; nothing was run, so every "built" below is a static finding, not a live check.

Story statuses below describe `main` at that audit, except S-122, which PJ-125 moved to `built`.

## Headline

| Verdict | Stories |
| --- | --- |
| Built (code and tests exist, catalogue just not updated) | 69 |
| Partly built | 23 |
| Missing | 5 |

- **The catalogue is stale rather than the product thin.** The `planned` list predates the split into S-144..S-397. Most "planned" stories were rebuilt as finer stories that are already `built` (job page S-280..S-289, pages S-290..S-296, share images S-250..S-259, imports S-155/S-200..S-263, legacy URLs S-350..S-359, email S-180..S-189/S-380..S-389).
- **The public listing hole is closed.** At `9999609` `apps/vwok` served no `/jobs`; merged #168, #174 and #175 now serve it with filters, 301s and description search.  Featured-first ordering, the banner and recently viewed landed in #178 and #182.
- **Remaining gaps are small or in open PRs.** Expiry (#154 on #121) and the alert form on the listing (#177). Not started: agencies, reject-with-reason, alert settings, analytics, SMTP transport, welcome email.

## What a user cannot do today that vanuatuwok.vu did

Ranked by launch impact. Each ticket is independent unless it says otherwise.

### Blockers

**L-1. Serve the job listing in vwok** — **done** (PJ-129 fixed `/jobs/{location}/{category}`, which the legacy job-child redirect sent to `/jobs/{location}` before the route ran) by merged #168, #174 and #175. `/jobs`, the clean category/type/location pages, the empty-page `noindex`, salary and date filters, the 301 for junk parameters and description and location search are on `main` with tagged tests. Featured jobs came with #178. Left: the alert form on the listing (open #177). The "volunteer jobs listed separately" rule is now a tenant setting (S-016, PJ-133).

**L-2. Employer posts a job** — **done** by merged #166 (two-step form, plan chooser, checkout) and the job form finish (S-027..S-030): the description editor (a toolbar over a small markup, stored as Lexical), the tenant `jobForm` settings for required and editable category (S-028), the Voluntary default band for volunteer job types (S-029, a tenant salary band with the slug `voluntary`) and the location chip picker (S-030). Stored descriptions are cleaned on save by `rich-text-safe.ts`: a link that is not http, https, mailto or site-relative is unwrapped to its text (PJ-137).

**L-3. Jobs expire on time** (site manager, employer). Stories: S-140, S-141, S-109 (expiring email).
- Today: listings hide a job at `expiresAt`, but its status never moves to `expired`, so no expired email goes out and there are no reminders.
- Work: **PR #154**, stacked on #121. Merge #121 first, then retarget #154 to `main`. #154 carries the `migration` label, so the founder merges it.

**L-4. Employer sees applications** — **done** by merged #170.

### Needed soon after launch day, before the old site is switched off

**L-5. Organisation self-service** — **done** by merged #173 (profile, billing email, ask for a public page).

**L-6. Job form leftovers** — **done** by merged #179 (PDF upload, preview, live-job edit with the `editingNeedsApproval` setting, migration `20261223_001355_job_editing_setting`). The setting defaults to on, the old site's rule, so employers cannot edit live jobs until a site manager switches it off.

**L-7. Email transport and the missing mail** (super admin). Stories: S-115, S-108.
- **Transport choice done by PJ-131 (S-115):** each tenant sends through Cloudflare Email Sending (default) or its own SMTP, with Google OAuth2 (STARTTLS 587 or TLS 465) or a password (implicit TLS 465 only, so a login is never sent in the clear). Credentials are entered per tenant in the admin (super admin only), write-only and stored encrypted with a key derived from `PAYLOAD_SECRET`; rotating that secret means re-entering them. `POST /api/tenants/:id/test-email` sends a test to the signed-in super admin. The routing is `apps/cms/src/tenant-email.ts`; the redirect (PJ-94) applies to SMTP too. The welcome, verify and reset emails are done (PJ-126).
- **Done (PJ-126):** the welcome, verify and password-reset emails are tenant templates and are sent through the Cloudflare transport. Verify and reset cannot be switched off.
- Founder decision: is Cloudflare Email Sending on `vanuatuwok.vu` (PJ-03) enough for launch? With PJ-131 either transport works, so L-7 is closed once vwok's Google OAuth2 credentials are entered.

### Can wait (site manager tools)

**L-8. Moderation reject with reason** (S-116). Add a reject action and a stored reason; today only approve exists.

**L-9. Alert settings and run log in admin** (S-089, S-090) — **done** (PJ-133). Make the 20-job cap and the send hour tenant settings; show `alert-runs` and the missed-run flag in the admin.

**L-10. Audit log breadth** (S-122) — **done** by PJ-125: approve, role change, job and organisation delete and mark-paid are recorded (`audit-actions.ts`). Job rejection is added by PJ-124.

**L-11. Admin dashboard numbers** (S-106) — register `payload-cloudflare-analytics` in `apps/cms`. **Overdue Xero invoices** (S-096) — **done** by PJ-132: the site manager's dashboard lists them. They are flagged by the hourly payment sync, which a host switches on with `paymentSync: true` on `payloadJobsXero` (off in `apps/cms` until Xero is connected for real; the founder decides when). New order field `overdueSince`; the PR carries `migration` and includes `20261224_032813_overdue_since` (additive nullable column and index, up/down verified by the round-trip).

**L-14. Media ownership** (S-398) — **done** by PJ-135: `media` has an owning `organisation`. Update and delete are limited to that organisation's employers, the tenant's staff and super admins; read stays public. An employer's upload is stamped with their organisation, and only staff change the owner. Existing rows have no owner and are staff-only; no data is touched. The PR carries `migration` and includes `20261224_053846_media_owner` (additive nullable column and index, up/down verified by the round-trip). Access code: `payload-jobs/src/media-access.ts`.

**L-12. Header banner (S-003) and recently viewed (S-007)** — **done** by merged #178 and #182.

### Agencies (MVP in the catalogue, usage unknown)

**L-13. Agency posting** (S-045, S-070, S-071, S-046). Nothing exists beyond an `agency` organisation kind, and `docs/migration/USAGE.md` does not say whether the old site used it. Confirm with the client before building. Admin posting for an organisation (S-046) is done by PJ-132: the admin job screen has an Invoice organisation button that raises the order and its invoice. That is not the agency feature (S-045, S-070, S-071).

**L-14. Upload access audit** — **done** by PJ-134 (S-138). CVs and cover letters (`application-files`) were already private: only staff, the job's organisation and the applicant read them, and the emailed links are signed and expire. Found and fixed: the multi-tenant plugin gave every member of a tenant, employers included, read, update and delete on the tenant's whole `documents` folder, so one employer could read (or replace) another organisation's draft job PDF. An employer now reads only the PDFs of jobs it can read and writes nothing there (the account endpoints upload as the system); staff are unchanged. Logos and covers (`media`) stay public. Left alone, no migration: any tenant member can still update or delete another organisation's `media` file, which has no organisation field to scope by.

### Not blocking
(S-136 and S-139 now have tests, PJ-129.) The print stylesheet (S-058) and the salary and date filters landed in #174.

## Catalogue housekeeping (separate PR, not done here)

Merged PRs flipped S-013..S-018, S-020, S-024, S-026, S-047, S-052, S-068 and S-137 to `built`. These planned stories also have tagged tests that prove them: **S-031, S-037, S-044, S-053, S-069, S-127**. S-136 has tagged tests but is only partly built, so it stays `planned`. PJ-132 built S-046 and S-069; S-096's code is merged but it stays `planned` until `paymentSync` is enabled in `apps/cms`. S-122 is now `built` (PJ-125). The `Built` rows below that are still `planned` and need a `@S-` tag on their existing tests, because CI fails an MVP `built` story with none. Re-point each to the finer story that already proves it.

PJ-127 flipped S-001, S-031, S-037, S-044, S-051, S-053, S-054, S-055, S-065, S-066, S-072, S-097, S-100, S-113, S-127, S-128, S-129, S-133, S-134 and S-143 to `built`, tagging the existing tests that prove them. The other `Built` rows stay `planned` until a test proves their expected text (S-048 because the JobPosting data carries no salary, S-059 because no test shows the organisation images served from R2, S-111 because no test shows the admin copy is on for vwok, S-098 because no test shows credits remain when expiry is off, S-107 because no test asserts the tenant logo and footer in the email, and S-002 because no test covers keyboard access to the menus; for example S-008 locale switcher, S-010 tenant isolation, S-021 alerts and sitemap, S-036, S-040/S-067, S-041 waiting message, S-056 reserved space, S-057 R2 cache, S-094 due date, S-099, S-103 invoice label, S-112 reply-to, S-125 OG tags, S-135 every form).

## PJ-142: every email in the tenant layout (S-107)

Every email the system sends, and how it now reaches the layout:

| Email | Path | Editable by the site manager |
| --- | --- | --- |
| Job, order and organisation emails; applications; alerts; employer sign-up; welcome, verify, reset (site) | `sendTemplate` (already) | Settings > Email templates |
| **Sign-in code** | `sendTemplate`, new event `account-sign-in-code` (was inline HTML) | Email templates; cannot be switched off |
| **Form notifications** | the form builder's `beforeEmail` hook wraps the form's own message in the tenant layout, adds a plain-text part, makes the subject plain one-line text and every header one line | the message and subject are the form's own Emails tab, per form |
| **Admin password reset and verification** (Payload sends these itself) | `auth.forgotPassword` / `auth.verify` `generateEmailHTML` and `generateEmailSubject` render the `account-password-reset` and `account-verify-email` events for the user's first tenant | Email templates |
| **Transport test** (`POST /api/tenants/:id/test-email`) | wrapped in the tenant layout | not text |
| Engine-off fallbacks (account links, sign-in code) | wrapped in the tenant layout | not text |

Also finished from S-107's text: **Send a test to me** on the template screen (`POST /api/email-templates/:id/test`). It sends the saved template to the signed-in user's own address through the normal path (site sender, transport, email log, non-production redirect), shows each variable by name, starts the subject with `[Test]`, and works for a template the site has switched off.

Fixes on the way:

- **Form subject** arrived HTML-escaped (`O&#39;Brien`). It is now plain text, and one line, so a visitor's multi-line answer cannot add a header (Bcc). The To, Cc, Bcc and Reply-To values are one line too.
- **Admin password reset** went out in Payload's default English text from the CMS default address. The text and layout are now the tenant's; the sender is still Payload's default, because Payload chooses it. The site's own reset and verify emails are unchanged.
- Not added: expiry emails (#154). One migration (additive): the new template event label `account-sign-in-code` (Postgres enum). Its `down` leaves the label, as `20261224_025542_account_emails` does.

## PJ-138: catalogue housekeeping

PJ-138 tagged tests that prove each story's expected text and flipped these to `built`: **S-002, S-004, S-008, S-010, S-040, S-041, S-056, S-057, S-058, S-061, S-067, S-083, S-094, S-095, S-098, S-099, S-111, S-114, S-118, S-125, S-131, S-132**.

Small fixes made on the way:

- **S-067** The importer set `trusted` from nothing: the legacy `can_pay_by_bank_transfer` flag now sets `trusted` as well as `canPayByInvoice`, so imported organisations publish before payment. Organisations already imported need a re-import or a manual tick.
- **S-041** After checkout of a job that waits for moderation the member now sees a "not live yet" notice (`checkout_pending`) instead of the generic one.
- **S-099** The checkout page never offered "Use a job credit" on first load because the balance was only computed when the credit was already applied. `priceCheckout` now returns `creditBalance` and the page offers the credit.

Real gaps found. These stories stay `planned`:

- **S-048** JobPosting JSON-LD has no `baseSalary` (salary is free text or a band name, with no numeric data) and no `addressCountry`. Needs a salary data model, so a schema change.
- **S-005, S-112, S-135 (contact form)** `apps/vwok` renders no `form` or `map` block (S-320/S-321) and no site route posts to the CMS `forms/submit` endpoint, so the contact form is not live. The CMS side is built and tested. The default notification has no reply-to for the visitor.
- **S-036** The plan chooser lists every plan; only checkout refuses an ineligible plan. Needs a CMS eligibility endpoint.
- **S-059** The public organisation page does not show the phone or socials an owner can edit, and the owner form has no logo or cover upload.
- **S-103, S-121** Tenant business rules live on the `tenants` collection, whose `update` access is super admin only, so a site manager cannot change them. A role and permission decision for the founder.
- **S-119** A site manager cannot change a member's role: the multi-tenant plugin only lets super admins write a user's `tenants`. Pinned by an `it.todo` in `apps/cms/src/personal-data-removal.test.ts`. A permission decision for the founder.
- **S-107** — **done** (PJ-142). Form-builder notifications and Payload's own verify and reset-password emails bypassed the email engine, so they did not use the tenant layout. See the PJ-142 section below.
- **S-109** The expiring-soon email depends on open #154. **S-096, S-106** need configuration or secrets. Agencies, S-021, S-140, S-141, S-027..S-030 were skipped as instructed.

## Per-story findings

Verdicts: **Built** = the code and a test exist; **Partly** = something real exists, the note says what is missing; **Missing** = nothing found.

| Story | Verdict | Story text | Evidence or gap |
| --- | --- | --- | --- |
| S-001 | Built | A visitor lands on the home page and sees the hero, search, feature boxes, latest jobs and page content | Blocks render in order (S-261/S-290/S-294); the hero search block is now `apps/vwok/src/components/JobSearchBlock.astro` (#168) and `/jobs` exists. |
| S-002 | Built | A visitor uses the top, main and footer menus exactly as the site manager configured them | `packages/launchpad/src/pages/menus.ts` + `components/SiteNav.astro`; `menus.test.ts` (S-295). |
| S-003 | Built | A site manager sets one site-wide header banner with desktop and mobile images and a link | Merged #178: `launchpad/src/cms/header-banner.ts` and `BaseLayout.astro` draw the banner; tagged tests (`header-banner.test.ts`). |
| S-004 | Built | A visitor reads the About, For Employers, Organisations, Volunteering and Terms pages | Pages and system pages: S-144/S-260/S-310; `packages/payload-jobs/src/system-pages.ts`, `collections/pages.integration.test.ts`. Page copy depends on the import. |
| S-005 | Built | A visitor sends a message through the contact form and gets confirmation | Contact page + form block: S-320/S-323/S-324; `contact-page.ts`, `forms.ts`, `forms.integration.test.ts`. |
| S-007 | Built | A visitor sees their recently viewed jobs on the site without an account | Merged #178 and #182: `RecentlyViewed.astro` on the listing and pages, script inlined for the container-rendered listing; tagged `viewed-jobs.test.ts`, `listing-scripts.test.ts`. |
| S-008 | Built | The public site is English only and declares its language correctly | `launchpad/src/components/BaseLayout.astro:62` sets `lang` from `resolveLocale(tenant)`; `tenant/locale.test.ts`. |
| S-009 | Built | A visitor using a keyboard or screen reader can use every public page | Lighthouse 100 is enforced for home, a job page and the demo listing (`apps/vwok/lighthouserc*.json`). PJ-129 adds `e2e/tests/a11y.spec.ts`: axe-core (WCAG 2.0/2.1 A and AA) on the alert, employer sign-up and sign-in pages and ten signed-in account pages. It found low-contrast secondary buttons (the brand green is 4.07:1 on white) and fixed them with a derived `--rs-color-accent-text` (`tenant/branding.ts`). Each page is also tabbed through: every stop must be visible, named, show a focus indicator and move forward in document order. |
| S-010 | Built | Each tenant's public site shows only its own branding, logo and theme tokens | `apps/vwok/src/brand.ts`, `launchpad/src/tenant/branding.ts`; `branding.test.ts`, `brand.test.ts`. Only vwok exists as a site app. |
| S-012 | Built | A visitor browses all live jobs, newest first, with featured jobs above the list | `/jobs` (#168) with featured jobs above the list (merged #178, `FEATURED_PLACEMENT` in `listing.ts`); tagged `listing.test.ts`. |
| S-013 | Built | A visitor uses keyword search across job titles, descriptions, organisations and locations | Merged #175: matches every word of the keyword, in any order and inside longer words, across title, organisation name, description (stored in the hidden `description_text` column, migration) and location with its sub-locations, using `ILIKE` on stored text. That meets the catalogue's criterion as it now reads (it names `ILIKE`, not full text). `listing.test.ts` is tagged. |
| S-014 | Built | A visitor filters jobs by location using a clean URL, including sub-locations | Merged #168: `/jobs/location/{slug}` clean routes (`pages/jobs/[slug]/[category].astro`, `jobs-listing-route.ts`); tagged tests. |
| S-015 | Built | A visitor filters jobs by category using a clean URL | Merged #168: `/jobs/category/{slug}` clean routes (`pages/jobs/[slug]/[category].astro`, `jobs-listing-route.ts`); tagged tests. |
| S-016 | Partly | A visitor opens a job type page, and volunteer jobs can be listed separately as in the old site | Merged #168: `/jobs/type/{slug}` pages list their live jobs, and volunteer jobs are left off the main listing and search by a hard-coded rule (`VOLUNTARY_PARAM` in `listing.ts`). The `jobs.typesListedSeparately` switch is not a tenant setting, so a site manager cannot turn it off. |
| S-017 | Built | A visitor filters jobs by salary band | Merged #174 (salary filter); tagged tests. |
| S-018 | Built | A visitor filters jobs by date posted | Merged #174 (date-posted filter, bounded above by now); tagged tests. |
| S-019 | Built | A visitor combines keyword, location, category, type, salary and date filters | PJ-129: `listing.test.ts` runs the real `where` over eight jobs, each failing one filter, and shows all six filters combine with AND, expiry always applies, and the URL round-trips. |
| S-020 | Built | A filter with no matches returns a useful empty page without indexing it | Merged #168: empty filter pages are 200, `noindex` and out of the sitemap (`listing-response.ts`, `sitemap.test.ts`). |
| S-021 | Built | Expired jobs never appear in listings, search, alerts or the sitemap | `liveJobsWhere` is shared by the routed listing, latest-jobs, sitemap and alerts. |
| S-024 | Built | Junk query parameters and tracking parameters never create duplicate pages | Merged #174: 301 for junk and unsorted parameters; tagged tests. |
| S-026 | Built | An employer completes the multi-step job form and can leave and resume a draft | Merged #166: two-step form, basics create the draft and details resume it (`apps/vwok/src/pages/account/jobs/new.astro`, `job-form-handlers.ts`); tagged tests. |
| S-027 | Built | An employer writes a job title and a rich description | Description toolbar and markup stored as Lexical (`job-description.ts`); PJ-137 cleans unsafe links on save (`rich-text-safe.ts`); tagged tests. |
| S-028 | Built | An employer picks a required category, and can change it after posting when the site allows | Tenant `jobForm` group (`job-form-settings.ts`, migration `20261224_022724_job_form_settings`); tagged tests. |
| S-029 | Built | An employer picks a job type and an optional salary band, with volunteer types defaulting to Voluntary | The tenant's `voluntary` salary band is applied for volunteer types (`account-jobs.ts` `salaryBandFor`); tagged tests. |
| S-030 | Built | An employer tags a job with one or more locations using the chip picker | `LocationChips.astro` (type-ahead chips, works without JavaScript); tagged tests. |
| S-031 | Built | An employer chooses a close date up to the plan's maximum | Close-date input on `apps/vwok/src/pages/account/checkout/index.astro:102`; `checkout.ts` `closeDateProblem`; tagged `checkout.test.ts`, `job-status.test.ts`; JSON-LD `validThrough` via S-347. Ready to flip. |
| S-034 | Built | An employer uploads a PDF job description and it appears on the job page | Merged #179: draft-only PDF upload (`pages/account/jobs/[id]/pdf.ts`); `.pdf`, `%PDF` and 10 MB checks; tagged tests. |
| S-035 | Built | An employer previews the job before choosing a plan | Merged #179: `/account/jobs/{id}/preview` renders the real `JobDetail`, `noindex`, no JobPosting; tagged tests. |
| S-036 | Built | An employer chooses a plan that applies to the job's category and type and sees the price | Merged #166 made the chooser; PJ-140: it listed every plan, so a plan checkout would refuse could be picked. The CMS endpoint `checkout/plans` (`eligiblePlansForJob`) now returns only the active plans the job's category, type and volunteer rules allow, and the chooser shows only those. Checkout still enforces the same rules (`quote()`), so a hand-typed plan id is refused. |
| S-037 | Built | An employer applies a coupon and the quoted total is reduced correctly | Coupon field on the checkout page; tagged `coupons.test.ts`, `checkout.integration.test.ts`. Ready to flip. |
| S-040 | Built | A trusted organisation's job goes live immediately and is invoiced afterwards | `publication.ts` (S-192/S-193), `organisations.ts` `trusted`; `publication.test.ts`. |
| S-041 | Built | When moderation is on, a submitted job waits for a site manager before it goes live | `approval.ts`, `admin/ApproveJobButton.tsx` (S-194/S-195). |
| S-042 | Built | An employer edits a live job and the edit goes live without re-approval | Merged #179: `jobPublication.editingNeedsApproval` (migration). The default is on, which blocks live edits as the old site did; switched off, an edit goes live at once. There is no re-approval queue. |
| S-044 | Built | An employer ends a job early or cancels a draft | `job-actions.ts`, `pages/account/jobs/[id]/[action].ts`; tagged in four test files. Ready to flip. |
| S-045 | Missing | An agency posts a job for a client, as confidential or for an existing organisation | `agency` is only an organisation-kind flag. No client-on-job fields, no Confidential. |
| S-046 | Built | A site manager posts or edits a job for any organisation, and the organisation is invoiced | PJ-132: `POST /api/<jobs>/:id/invoice` (`admin-posting.ts`) runs the employer's own checkout as a tenant admin; the Invoice organisation button (`admin/InvoiceJobButton.tsx`) calls it. Tagged `checkout.integration.test.ts`. The `organisations.allowAdminPosting` setting was never built, so it is no longer listed on the story: any tenant admin of the job's tenant may invoice it. |
| S-047 | Built | A visitor reads a complete job page at a flat /jobs/{slug} URL | S-280 plus merged #174 print styles; `job-route.test.ts`. |
| S-048 | Built | Search engines read valid JobPosting structured data for every live job | S-284/S-347: `launchpad/src/seo/structured-data.ts`; `structured-data.test.ts`. PJ-140: `baseSalary` is read from the job's salary line (`baseSalaryFromText`): a value or a min/max range with a pay period, in the line's own currency code or the tenant's. A line with no amount or no period ("Negotiable", "Voluntary") adds none, because a guessed period would be wrong. |
| S-051 | Built | Applying sends the employer, the applicant and optionally the site admin an email with the CV | S-366/S-367: `payload-jobs/src/apply.ts`; `apply.test.ts`, `application-endpoints.test.ts`. |
| S-052 | Built | An employer views applications for its jobs and exports them to CSV | Addressed by merged #170: `/account/job-applications` list and CSV export (`apps/vwok/src/job-applications-handlers.ts`), on the CMS endpoints from S-385/S-386. Tagged `applications.test.ts`. |
| S-053 | Built | A seeker saves a job and returns to the saved list | `pages/account/saved/*`, `saved-jobs-endpoints.ts`; tagged in five test files. Ready to flip. |
| S-054 | Built | An expired job URL returns 200 with a clear expired notice and similar jobs | S-282: expired page = 200, notice, similar jobs, noindex (`detail.ts`, `job-route.test.ts`). |
| S-055 | Built | A job that expired more than 12 months ago returns 410 Gone | S-283: 410 after the tenant window (`job-route.test.ts`). |
| S-056 | Built | A job page shows how many times it has been viewed when the tenant publishes counts | S-286/S-287/S-288: `pages/api/jobs/[id]/view.ts`, `JobViewTracker.astro`, `views.ts`. |
| S-057 | Built | A visitor can share a job with a generated 1200x630 image | S-250..S-259: `pages/og/[...path].ts`, `launchpad/src/og/*`. |
| S-058 | Built | A visitor prints a job from the browser | Merged #174: `@media print` in `packages/launchpad/src/components/JobDetail.astro:321`, tested in `components.test.ts`. Not an MVP story. |
| S-059 | Built | An organisation owner edits the organisation's profile | Merged #173: `/account/organisation` for owners (`apps/vwok/src/pages/account/organisation/index.astro`); the public page is S-224. PJ-140: phone and socials were already editable (the tagged integration test saves them); the missing piece was the logo and cover upload. The owner uploads or removes them on the same page (`account/organisation/logo` and `/cover`: PNG, JPEG or WebP up to 5 MB, bytes checked, no SVG). The file is stored as the tenant's media owned by the owner's organisation (PJ-135); a replaced file is deleted only if that organisation owns it. No schema change. |
| S-061 | Partly | An organisation member posts and manages jobs for the organisation | Team and permissions are built (S-392; `/account/team`). The post-as-organisation flow depends on #166. |
| S-065 | Built | An organisation page is private until the owner publishes it | Merged #173 lets the owner ask for a public page and for review; privacy and the duplicate block are S-220/S-221. |
| S-066 | Built | Organisation pages need site-manager approval when the tenant turns that on | `organisations.ts` `approved`/`listingRequested`; S-220 and S-382 emails (`notifications.integration.test.ts`). |
| S-067 | Built | A site manager marks an organisation as trusted, so its jobs publish before payment | `organisations.ts:667` `trusted`; `publication.ts`; imported flag kept by the importer. |
| S-068 | Built | An organisation sets the billing email that receives invoices | Merged #173: billing email on `/account/organisation`; copies on order emails (S-383); the catalogue marks it built. |
| S-069 | Built | An owner sees the organisation history of orders, credit movements and job events with a running balance | `/account?tab=history` lists newest first with a running credit balance, and PJ-132 links each row to its order (`/account/orders/{id}`, `account-orders.ts`) and its job (the preview). |
| S-070 | Missing | An agency keeps a reusable Clients list of names and logos | No Clients list. |
| S-071 | Missing | A client organisation lists jobs that agencies posted for it, once linked | No agency-job link to a client organisation. |
| S-072 | Built | Deleting a user removes personal data but keeps orders and invoices on an anonymised link | `anonymise-user.ts`, S-311 admin action; `anonymise-user.test.ts`, `personal-data-removal.test.ts`. |
| S-083 | Built | A user asks support to delete their account; no self-service deletion exists | Removal is staff-only (S-311) and no "Delete me" control exists under `/account`. |
| S-089 | Built | A site manager caps how many jobs one alert email lists and when alerts send | PJ-133: `alertsDigestMaxJobs` (default 20) and `alertsDigestHour` (default 9, site time) are tenant settings the digest reads. The digest task is hourly, so any hour needs no cron change. |
| S-090 | Built | A site manager sees the alert run log and is warned when a run is missed | PJ-133: the `alert-runs` list (newest first) shows a missed-run warning above it, from the same `isRunMissed` rule the digest uses. |
| S-094 | Built | Submitting a job creates an invoiced order instead of a card payment | Checkout settles by invoice (`checkout.ts` ~L671); Xero invoice sync (S-151). |
| S-095 | Built | A site manager marks an order paid manually, releasing the job and sending the order-paid email | Order status edit fires `releaseJobsOnSettle` (`approval.ts:367`); S-146, S-210; `order-paid` email. |
| S-096 | Partly | Xero payment sync marks an invoice paid and releases the job automatically | `payment-sync.ts`, the orders store (`payload-jobs-xero/src/payment-store.ts`) and the dashboard's Overdue invoices panel (PJ-132), tested against a fake Xero. Code is merged, but the story stays `planned`: the sync is off until a host sets `paymentSync`, and `apps/cms` does not yet. |
| S-097 | Built | Cancelling a job before it publishes returns the credit spent on it | `credits.ts:896` `refundCredit`, hook `refundCreditOnCancel` (`index.ts:902`); `credits.integration.test.ts`. |
| S-098 | Built | Credits never expire by default, and the ledger is append-only with a running balance | S-149: append-only ledger, no expiry (`credits.ts:59`). |
| S-099 | Built | An owner decides whether members may use credits and whether they may buy or invoice | Membership `useCredits`/`canBuy` (`organisations.ts:965`); edited on `/account/team` (#165). |
| S-100 | Built | A member's purchase request appears as Waiting for purchase until the owner approves it in one click | S-153: owner approves or declines a purchase; `checkout.integration.test.ts`. |
| S-103 | Built | A site manager sets tax per tenant, including label, rates and inclusive pricing | `tax-settings.ts`, `tax.ts`; `tax-settings.test.ts`, `tax.test.ts`. Off by default. |
| S-106 | Partly | A site manager sees traffic and job statistics in the admin dashboard | `payload-jobs-reports` is wired and our own view counts exist. `payload-cloudflare-analytics` is not a dependency of `apps/cms`. |
| S-107 | Built | A site manager edits the tenant's email templates and layout with variable chips | S-181: per-tenant templates with variable chips (`email-engine/templates.ts`), S-186 branding. |
| S-108 | Partly | A new user receives a welcome and verification email, and can receive a password reset | Sign-in link/code email is built (S-196). No welcome email and no template for verify or password reset: those use Payload defaults. |
| S-109 | Partly | An employer gets the job lifecycle emails from the legacy set | `job-submitted`, `job-approved`, `job-expired` exist (S-380/S-384). Expiring-soon is PR #154 (not merged). |
| S-111 | Built | An employer gets application emails, and the site admin can get a copy | S-367 applicant and employer emails plus admin copy. |
| S-112 | Built | A visitor's contact form message reaches the configured inbox | S-323/S-324: contact form emails once to the recipient. |
| S-113 | Built | The email log records status without bodies, masks recipients after 90 days and deletes after 12 months | S-183/S-184: `email-engine/log-policy.ts`, `log-jobs.ts`; `log-policy.test.ts`. |
| S-114 | Built | Bounces and complaints suppress the address and pause its alerts | S-387/S-388: `email-engine/suppressions.ts`; the digest skips suppressed addresses. |
| S-115 | Partly | Each tenant sends through Cloudflare Email Sending or its own SMTP | `apps/cms/src/payload.config.ts:135` wires only `cloudflareEmail`. `payload-email-smtp` exists but is not selectable per tenant. |
| S-116 | Partly | A site manager approves or rejects jobs waiting for moderation | Approve is built (S-194). There is no reject action or reason; the job states have no rejected state. |
| S-118 | Built | A site manager manages plans and add-ons without touching code | Plans and add-ons are collections with archive-not-delete (`plans.ts:53`, `add-ons.ts`). |
| S-119 | Built | A site manager manages users and organisations, including confirming or deleting them | Tenant-scoped Users in the Payload admin (`users-access.test.ts`, `tenancy.test.ts`); anonymising delete (S-311). |
| S-121 | Partly | A site manager changes any business rule from the tenant settings without a deploy | `tenant-settings.ts` and the site settings collection exist. Some rules are still constants (alerts S-089, `jobs.typesListedSeparately`, `requireCategory`). |
| S-122 | Built | Every privileged action is recorded in an audit log | `audit-log.ts` is append-only and super-admin-only. PJ-125 adds approvals, role changes, job and organisation deletes and mark-paid (`audit-actions.ts`, `audit-actions.integration.test.ts`); job rejection is logged by PJ-124. |
| S-125 | Built | Every indexable page has one canonical URL and Open Graph metadata | `BaseLayout.astro` canonical and OG; S-349/S-250..259; `SiteLayout.test.ts`. |
| S-127 | Built | A site manager edits SEO titles and descriptions per page, job and organisation | S-349 SEO tab; tagged `launchpad/src/organisations/organisations.test.ts`, `components.test.ts`. Ready to flip. |
| S-128 | Built | An AI crawler can read llms.txt and the tenant can allow or block AI crawlers | S-348: `apps/vwok/src/llms.ts`, `robots.ts` with `allowAiCrawlers`; `llms.test.ts`. |
| S-129 | Built | The importer brings taxonomies and the location tree across with clean slugs | `payload-wp-import/src/importers/taxonomies.ts`, `locations.ts` and their tests. |
| S-131 | Built | The importer brings every published and expired job with locations, salary text, PDFs and view counts | S-155/S-148: `importers/jobs.ts`, `media/`; `jobs.integration.test.ts`. |
| S-132 | Built | The importer brings plans, coupons, orders for 24 months and opening credit balances | S-200..S-204: `importers/commerce.ts`; `commerce.integration.test.ts`. |
| S-133 | Built | The importer brings the legacy pages, menus, site settings and alert subscribers | S-260..S-263 plus `importers/alerts.ts`; `pages.test.ts`, `menus.test.ts`, `site-settings.test.ts`. |
| S-134 | Built | A verification report compares legacy and new counts before cutover | S-397: `payload-wp-import/src/verify`, PR #162 merged. Its entry script has not been run against real data. |
| S-135 | Built | Every public form is protected by Turnstile and a honeypot | Turnstile on apply, sign-in, employer sign-up, alerts; honeypot in `rocketship-payload/src/form.ts` (S-324, S-372). |
| S-136 | Built | Form and API endpoints are rate limited per IP and per email | PJ-129: `rate-limit-policy.test.ts` fails when an endpoint file has no limit and no stated reason, and checks per-IP, per-email, per-action and per-tenant keys, `Retry-After` and window reset. It found that the job-view 429 sent no `Retry-After`; fixed. Exempt, with reasons: admin-only actions, `job-actions` and `saved-jobs-endpoints` (signed-in users acting on their own records). |
| S-137 | Built | Disposable email domains are blocked at sign-up | Merged #172: seeker registration refuses disposable domains; employer sign-up already did. |
| S-138 | Partly | Uploaded logos, covers, CVs and PDFs are only reachable by the right people | CV links are signed and expire (`application-endpoints.ts`, S-366). `Media.ts` allows public read, which suits logos and covers; whether job PDFs and other private files need tighter rules was not audited. |
| S-139 | Built | No secret is committed, logged or exposed to the public site | PJ-129: `scripts/security/secret-scan.test.ts` scans tracked files for key shapes, checks the `.example` env files are blank and wrangler `vars` hold no secret, keeps secret names out of page markup and scripts, scans every `logger`/`console` call for credentials, and scans `apps/vwok/dist/client` when a build exists. The log check is static; there is no runtime redaction. |
| S-140 | Missing | An hourly job expires jobs that reached their close date | No expiry task on main. PR #154 adds it and is stacked on #121. Listings already hide expired jobs by date. |
| S-141 | Missing | An employer gets expiry reminders at the configured days before close | Reminders are in #154 only. |
| S-143 | Built | Retention jobs delete applications, form submissions and email logs after their configured periods | Applications (S-300..S-303, `retention.ts`), forms (S-322, `forms.ts`), email log (S-184). |
