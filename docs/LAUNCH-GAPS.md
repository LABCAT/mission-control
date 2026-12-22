# Launch gaps: what is really missing from the 97 "planned" stories

Audit of `docs/features/catalogue.yaml` against `main` at `9999609` (22 Dec 2026), plus open PRs #166, #154 and #121. Corrected after #168 (listing) and #170 (employer applications) merged; only S-052 was re-verdicted from them. Read from the code and tests only. Nothing was run, so every "built" below is a static finding, not a live check.

No story status was changed in this PR.

## Headline

| Verdict | Stories |
| --- | --- |
| Built (code and tests exist, catalogue just not updated) | 47 |
| Partly built | 40 |
| Missing | 10 |

- **The catalogue is stale rather than the product thin.** The `planned` list predates the split into S-144..S-397. Most "planned" stories were rebuilt as finer stories that are already `built` (job page S-280..S-289, pages S-290..S-296, share images S-250..S-259, imports S-155/S-200..S-263, legacy URLs S-350..S-359, email S-180..S-189/S-380..S-389). Only 10 of the 97 have a test tagged with their own id (the S-001, S-003, S-004 and S-042 tags are fixtures in `scripts/features/report.test.ts`).
- **The one real hole is the public listing.** `apps/vwok` has no `/jobs`, no `/jobs/category|type|location/...` and no search results page. Only `packages/launchpad/demo` serves them. The code to build them is there, but vwok does not call it.
- **The employer side is nearly done.** After the open PRs, what remains is editing a live job, a PDF upload, a preview, an applications screen, the organisation profile and agencies.

## What a user cannot do today that vanuatuwok.vu did

Ranked by launch impact. Each ticket is independent unless it says otherwise.

### Blockers

**L-1. Serve the job listing in vwok** (*partly addressed: #168 merged 22 Dec, see below*) (seeker, visitor). Stories: S-012, S-013, S-014, S-015, S-016, S-019, S-020, S-021, S-024, plus the home search box (S-001).
- Update: merged #168 now serves `/jobs`, the clean category/type/location pages and the home `job-search` block (S-014/015/016/020 and the sitemap). Not re-audited here. Still open: keyword search over description and location with full text (S-013), salary and date filters (S-017/S-018) and the 301 on junk parameters (S-024), which should be checked against #168.
- Before #168: the home page's "all jobs" link, the 404 page's search form, the alert pages and every legacy redirect (S-351, S-355, S-356) point at `/jobs` and `/jobs/category/...`, and they all answer 404. The sitemap already lists those URLs.
- Work: add `apps/vwok/src/pages/jobs/index.astro` and a `/jobs/{category|type|location}/{slug}` route that call `loadJobListing`/`serveJobListing` from `packages/launchpad/src/jobs/listing.ts`; register a renderer for the home `job-search` block; reuse the existing 5-minute edge cache. Add an `@S-` test per story.
- Size: about one PR. The demo pages (`packages/launchpad/demo/src/pages/jobs/`) are the template.
- Decision for the founder: the old site searched with Postgres full text. The new listing uses a title and company `like`.

**L-2. Employer posts a job** (employer). Stories: S-026, S-027, S-028, S-029, S-030, S-036 (and S-061).
- Today: no form on main, so an employer cannot create a job at all.
- Work: **PR #166** covers this as a single-page form with plan chooser. It is not the multi-step form in the story, uses plain text rather than the rich editor, and uses multi-selects rather than chips. Review for launch, then split the leftovers into L-6.

**L-3. Jobs expire on time** (site manager, employer). Stories: S-140, S-141, S-109 (expiring email).
- Today: listings hide a job at `expiresAt`, but its status never moves to `expired`, so no expired email goes out and there are no reminders.
- Work: **PR #154**, stacked on #121. Merge #121 first, then retarget #154 to `main`. #154 carries the `migration` label, so the founder merges it.

**L-4. Employer sees applications** (employer). Stories: S-052. *Done: merged #170.*
- Today: the CMS has the list, CSV and signed CV links (S-385/S-386). The site has no screen for them, so an employer sees an application only in the email.
- Work: add `/account/jobs/{id}/applications` with a table and CSV link in vwok, using the existing endpoints.

### Needed soon after launch day, before the old site is switched off

**L-5. Organisation self-service** (org owner). Stories: S-059, S-065, S-068.
- Today: the owner has no site screen to edit the profile, set the billing email or request a public page. The data, access rules, approval and emails exist.
- Work: `/account/organisation` form (profile, billing email, "ask for a public page") calling the existing update access.

**L-6. Job form leftovers** (employer). Stories: S-034 (PDF upload), S-035 (preview), S-027 (rich text), S-042 (edit a live job without re-approval).
- Edit-live is the one that matters. Employers can only edit drafts, and there is no `editingNeedsApproval` setting.
- Four small tickets after #166 merges. S-042 needs a settings field, so it will carry `needs-migration`.

**L-7. Email transport and the missing mail** (super admin). Stories: S-115, S-108.
- `apps/cms/src/payload.config.ts` wires Cloudflare Email Sending only. The SMTP/Gmail OAuth2 adapter is built but not selectable per tenant. There is no welcome email, and verify and password-reset use Payload's default text.
- Founder decision: is Cloudflare Email Sending on `vanuatuwok.vu` (PJ-03) enough for launch? If yes, this drops to the welcome email and the two templates.

### Can wait (site manager tools)

**L-8. Moderation reject with reason** (S-116). Add a reject action and a stored reason; today only approve exists.

**L-9. Alert settings and run log in admin** (S-089, S-090). Make the 20-job cap and the send hour tenant settings; show `alert-runs` and the missed-run flag in the admin.

**L-10. Audit log breadth** (S-122). It records view-as only. Add approve, role change, delete, mark-paid.

**L-11. Admin dashboard numbers** (S-106) and **overdue Xero invoices** (S-096): register `payload-cloudflare-analytics` in `apps/cms` and list overdue orders.

**L-12. Header banner (S-003) and recently viewed (S-007).** Both are written but rendered nowhere.

### Agencies (MVP in the catalogue, usage unknown)

**L-13. Agency posting** (S-045, S-070, S-071, S-046). Nothing exists beyond an `agency` organisation kind, and `docs/migration/USAGE.md` does not say whether the old site used it. Confirm with the client before building. Admin posting for a client (S-046) is possible in the Payload admin today but does not raise an order.

### Not blocking
Print stylesheet (S-058, non-MVP), salary band and date-posted filters (S-017, S-018), a rate-limit policy test (S-136), a log and bundle secret scan (S-139). Add S-017/S-018 to L-1 if the client used them; `docs/migration/USAGE.md` is silent.

## Catalogue housekeeping (separate PR, not done here)

These planned stories already have tagged tests that prove them, so they can move to `built`: **S-031, S-037, S-044, S-053, S-069, S-127**. S-096, S-122 and S-136 have tagged tests but are only partly built, so they stay `planned`. S-052 was flipped by #170. After that, the 40 or so `Built` rows below with no tag need a `@S-` tag on their existing tests, because CI fails an MVP `built` story with none. Re-point each to the finer story that already proves it.

## Per-story findings

Verdicts: **Built** = the code and a test exist; **Partly** = something real exists, the note says what is missing; **Missing** = nothing found.

| Story | Verdict | Story text | Evidence or gap |
| --- | --- | --- | --- |
| S-001 | Partly | A visitor lands on the home page and sees the hero, search, feature boxes, latest jobs and page content | Home page renders CMS blocks in order, latest jobs featured first (S-290/S-294; `packages/launchpad/src/pages/view.ts`, `components/PageView.astro`). The hero's `job-search` block has no renderer in vwok and its target `/jobs` is a 404 (see L-1). |
| S-002 | Built | A visitor uses the top, main and footer menus exactly as the site manager configured them | `packages/launchpad/src/pages/menus.ts` + `components/SiteNav.astro`; `menus.test.ts` (S-295). |
| S-003 | Partly | A site manager sets one site-wide header banner with desktop and mobile images and a link | The field exists (`payload-jobs/src/collections/site-settings.ts:139`) and the importer fills it, but nothing in launchpad or vwok renders it. |
| S-004 | Built | A visitor reads the About, For Employers, Organisations, Volunteering and Terms pages | Pages and system pages: S-144/S-260/S-310; `packages/payload-jobs/src/system-pages.ts`, `collections/pages.integration.test.ts`. Page copy depends on the import. |
| S-005 | Built | A visitor sends a message through the contact form and gets confirmation | Contact page + form block: S-320/S-323/S-324; `contact-page.ts`, `forms.ts`, `forms.integration.test.ts`. |
| S-007 | Partly | A visitor sees their recently viewed jobs on the site without an account | Recording works (`launchpad/src/viewed-jobs`, `JobViewTracker.astro`), but `RecentlyViewed.astro` is rendered by no page and the "Viewed" pill lives on listing cards, which vwok does not serve. |
| S-008 | Built | The public site is English only and declares its language correctly | `launchpad/src/components/BaseLayout.astro:62` sets `lang` from `resolveLocale(tenant)`; `tenant/locale.test.ts`. |
| S-009 | Partly | A visitor using a keyboard or screen reader can use every public page | Lighthouse 100 is enforced for home, a job page and the demo listing (`apps/vwok/lighthouserc*.json`). Account, employer and alert pages have no a11y check. |
| S-010 | Built | Each tenant's public site shows only its own branding, logo and theme tokens | `apps/vwok/src/brand.ts`, `launchpad/src/tenant/branding.ts`; `branding.test.ts`, `brand.test.ts`. Only vwok exists as a site app. |
| S-012 | Partly | A visitor browses all live jobs, newest first, with featured jobs above the list | Listing and live-jobs rule are built in launchpad (`jobs/listing.ts`) but only the launchpad demo serves `/jobs`. vwok has no route (L-1). |
| S-013 | Partly | A visitor uses keyword search across job titles, descriptions, organisations and locations | `?q=` matches title and company with a CMS `like` query (`listing.ts` ~L240), not Postgres full text, and not description or location. Unrouted in vwok. |
| S-014 | Partly | A visitor filters jobs by location using a clean URL, including sub-locations | `?location=` includes child locations (`locationDescendantIDs`), but there is no clean `/jobs/location/{slug}` route anywhere. Unrouted in vwok. |
| S-015 | Partly | A visitor filters jobs by category using a clean URL | `/jobs/category/{slug}` exists only in `launchpad/demo`. Unrouted in vwok. |
| S-016 | Partly | A visitor opens a job type page, and volunteer jobs can be listed separately as in the old site | `/jobs/type/{slug}` and the `voluntary` switch exist only in the demo. No `typesListedSeparately` tenant setting was found. |
| S-017 | Missing | A visitor filters jobs by salary band | No salary filter in `JOB_LISTING_FILTER_NAMES` or `tenant/filters.ts`. |
| S-018 | Missing | A visitor filters jobs by date posted | No date-posted filter. |
| S-019 | Partly | A visitor combines keyword, location, category, type, salary and date filters | q, category, type, location and voluntary combine and round-trip the URL (`listing.test.ts`); salary and date are not there. |
| S-020 | Partly | A filter with no matches returns a useful empty page without indexing it | `listing.ts:777` emits `noindex` for an empty filter and the sitemap skips it (`sitemap.test.ts`). Unrouted in vwok. |
| S-021 | Partly | Expired jobs never appear in listings, search, alerts or the sitemap | `liveJobsWhere` is shared by latest-jobs, listing, sitemap and alerts. Expired jobs are hidden by `expiresAt` even without the cron. The listing itself is unrouted. |
| S-024 | Partly | Junk query parameters and tracking parameters never create duplicate pages | `canonicalQuery` in `listing.ts` drops junk params. Unrouted in vwok, so no 301 happens today. |
| S-026 | Partly | An employer completes the multi-step job form and can leave and resume a draft | Open PR #166: single-page form with resume by draft id. Not the multi-step form the story describes. Not on main. |
| S-027 | Partly | An employer writes a job title and a rich description | #166 saves plain text only; the Lexical editor is not claimed. The job page already renders Lexical safely (`lexicalToHtml`). |
| S-028 | Partly | An employer picks a required category, and can change it after posting when the site allows | #166 has a category select. Whether it honours the `requireCategory`/`categoryEditable` settings is not checked, and no such tenant setting exists on main. |
| S-029 | Partly | An employer picks a job type and an optional salary band, with volunteer types defaulting to Voluntary | #166 selects type and salary band. Volunteer default band is not confirmed. `displayedSalary` is on the job. |
| S-030 | Partly | An employer tags a job with one or more locations using the chip picker | #166 uses a multi-select, not the chip picker. The job already stores several locations. |
| S-031 | Built | An employer chooses a close date up to the plan's maximum | Close-date input on `apps/vwok/src/pages/account/checkout/index.astro:102`; `checkout.ts` `closeDateProblem`; tagged `checkout.test.ts`, `job-status.test.ts`; JSON-LD `validThrough` via S-347. Ready to flip. |
| S-034 | Partly | An employer uploads a PDF job description and it appears on the job page | `jobDescriptionPdf` field, job-page link and importer exist. No employer upload UI (not in #166). |
| S-035 | Missing | An employer previews the job before choosing a plan | No preview route or button anywhere. |
| S-036 | Partly | An employer chooses a plan that applies to the job's category and type and sees the price | Eligibility and price are enforced in `pricing.ts` (~L518) and shown at `/account/checkout`. The plan chooser is in #166 only. |
| S-037 | Built | An employer applies a coupon and the quoted total is reduced correctly | Coupon field on the checkout page; tagged `coupons.test.ts`, `checkout.integration.test.ts`. Ready to flip. |
| S-040 | Built | A trusted organisation's job goes live immediately and is invoiced afterwards | `publication.ts` (S-192/S-193), `organisations.ts` `trusted`; `publication.test.ts`. |
| S-041 | Built | When moderation is on, a submitted job waits for a site manager before it goes live | `approval.ts`, `admin/ApproveJobButton.tsx` (S-194/S-195). |
| S-042 | Missing | An employer edits a live job and the edit goes live without re-approval | Employers can only edit drafts (#166). No live-job edit, no `editingNeedsApproval` setting. Only the `job-edited-pending` email template exists. |
| S-044 | Built | An employer ends a job early or cancels a draft | `job-actions.ts`, `pages/account/jobs/[id]/[action].ts`; tagged in four test files. Ready to flip. |
| S-045 | Missing | An agency posts a job for a client, as confidential or for an existing organisation | `agency` is only an organisation-kind flag. No client-on-job fields, no Confidential. |
| S-046 | Partly | A site manager posts or edits a job for any organisation, and the organisation is invoiced | Staff can create and edit jobs in the Payload admin (jobs access). No verified path that raises the order and invoice for an admin-posted job. |
| S-047 | Partly | A visitor reads a complete job page at a flat /jobs/{slug} URL | S-280: `jobs/[slug].astro`, `launchpad/src/jobs/detail.ts`; `job-route.test.ts`. Print styles are missing, and the story lists them. |
| S-048 | Built | Search engines read valid JobPosting structured data for every live job | S-284/S-347: `launchpad/src/seo/structured-data.ts`; `structured-data.test.ts`. |
| S-051 | Built | Applying sends the employer, the applicant and optionally the site admin an email with the CV | S-366/S-367: `payload-jobs/src/apply.ts`; `apply.test.ts`, `application-endpoints.test.ts`. |
| S-052 | Built | An employer views applications for its jobs and exports them to CSV | Addressed by merged #170: `/account/job-applications` list and CSV export (`apps/vwok/src/job-applications-handlers.ts`), on the CMS endpoints from S-385/S-386. Tagged `applications.test.ts`. |
| S-053 | Built | A seeker saves a job and returns to the saved list | `pages/account/saved/*`, `saved-jobs-endpoints.ts`; tagged in five test files. Ready to flip. |
| S-054 | Built | An expired job URL returns 200 with a clear expired notice and similar jobs | S-282: expired page = 200, notice, similar jobs, noindex (`detail.ts`, `job-route.test.ts`). |
| S-055 | Built | A job that expired more than 12 months ago returns 410 Gone | S-283: 410 after the tenant window (`job-route.test.ts`). |
| S-056 | Built | A job page shows how many times it has been viewed when the tenant publishes counts | S-286/S-287/S-288: `pages/api/jobs/[id]/view.ts`, `JobViewTracker.astro`, `views.ts`. |
| S-057 | Built | A visitor can share a job with a generated 1200x630 image | S-250..S-259: `pages/og/[...path].ts`, `launchpad/src/og/*`. |
| S-058 | Missing | A visitor prints a job from the browser | No `@media print` anywhere in launchpad or vwok. Not an MVP story. |
| S-059 | Partly | An organisation owner edits the organisation's profile | Public page is built (S-224/S-346). The owner can only edit through the REST/admin access rules; no profile form on the site. |
| S-061 | Partly | An organisation member posts and manages jobs for the organisation | Team and permissions are built (S-392; `/account/team`). The post-as-organisation flow depends on #166. |
| S-065 | Partly | An organisation page is private until the owner publishes it | Private-until-published and duplicate block are built (S-220/S-221), but the owner has no screen to request or publish. |
| S-066 | Built | Organisation pages need site-manager approval when the tenant turns that on | `organisations.ts` `approved`/`listingRequested`; S-220 and S-382 emails (`notifications.integration.test.ts`). |
| S-067 | Built | A site manager marks an organisation as trusted, so its jobs publish before payment | `organisations.ts:667` `trusted`; `publication.ts`; imported flag kept by the importer. |
| S-068 | Partly | An organisation sets the billing email that receives invoices | `billingEmail` field and the order-email copy (S-383) are built. The owner has no screen to set it. |
| S-069 | Built | An owner sees the organisation history of orders, credit movements and job events with a running balance | `/account?tab=history` with balance; tagged `launchpad/src/account/index.test.ts`, `account-jobs.integration.test.ts`. Ready to flip. |
| S-070 | Missing | An agency keeps a reusable Clients list of names and logos | No Clients list. |
| S-071 | Missing | A client organisation lists jobs that agencies posted for it, once linked | No agency-job link to a client organisation. |
| S-072 | Built | Deleting a user removes personal data but keeps orders and invoices on an anonymised link | `anonymise-user.ts`, S-311 admin action; `anonymise-user.test.ts`, `personal-data-removal.test.ts`. |
| S-083 | Built | A user asks support to delete their account; no self-service deletion exists | Removal is staff-only (S-311) and no "Delete me" control exists under `/account`. |
| S-089 | Partly | A site manager caps how many jobs one alert email lists and when alerts send | Digest exists (PJ-48) but `DIGEST_MAX_JOBS = 20` and the run hour are constants, not tenant settings. |
| S-090 | Partly | A site manager sees the alert run log and is warned when a run is missed | `alert-runs` collection and `isRunMissed` exist, and the digest uses them. No admin view or warning shows them. |
| S-094 | Built | Submitting a job creates an invoiced order instead of a card payment | Checkout settles by invoice (`checkout.ts` ~L671); Xero invoice sync (S-151). |
| S-095 | Built | A site manager marks an order paid manually, releasing the job and sending the order-paid email | Order status edit fires `releaseJobsOnSettle` (`approval.ts:367`); S-146, S-210; `order-paid` email. |
| S-096 | Partly | Xero payment sync marks an invoice paid and releases the job automatically | `payment-sync.ts` and its tagged test are built. Overdue invoices are computed but no admin view shows them. |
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
| S-122 | Partly | Every privileged action is recorded in an audit log | `audit-log.ts` is append-only and super-admin-only, but records only view-as. Approvals, role changes, deletes and mark-paid are not logged. |
| S-125 | Built | Every indexable page has one canonical URL and Open Graph metadata | `BaseLayout.astro` canonical and OG; S-349/S-250..259; `SiteLayout.test.ts`. |
| S-127 | Built | A site manager edits SEO titles and descriptions per page, job and organisation | S-349 SEO tab; tagged `launchpad/src/organisations/organisations.test.ts`, `components.test.ts`. Ready to flip. |
| S-128 | Built | An AI crawler can read llms.txt and the tenant can allow or block AI crawlers | S-348: `apps/vwok/src/llms.ts`, `robots.ts` with `allowAiCrawlers`; `llms.test.ts`. |
| S-129 | Built | The importer brings taxonomies and the location tree across with clean slugs | `payload-wp-import/src/importers/taxonomies.ts`, `locations.ts` and their tests. |
| S-131 | Built | The importer brings every published and expired job with locations, salary text, PDFs and view counts | S-155/S-148: `importers/jobs.ts`, `media/`; `jobs.integration.test.ts`. |
| S-132 | Built | The importer brings plans, coupons, orders for 24 months and opening credit balances | S-200..S-204: `importers/commerce.ts`; `commerce.integration.test.ts`. |
| S-133 | Built | The importer brings the legacy pages, menus, site settings and alert subscribers | S-260..S-263 plus `importers/alerts.ts`; `pages.test.ts`, `menus.test.ts`, `site-settings.test.ts`. |
| S-134 | Built | A verification report compares legacy and new counts before cutover | S-397: `payload-wp-import/src/verify`, PR #162 merged. Its entry script has not been run against real data. |
| S-135 | Built | Every public form is protected by Turnstile and a honeypot | Turnstile on apply, sign-in, employer sign-up, alerts; honeypot in `rocketship-payload/src/form.ts` (S-324, S-372). |
| S-136 | Partly | Form and API endpoints are rate limited per IP and per email | Rate limits exist on apply, forms, alerts, views, sign-in and checkout. No single policy or Retry-After test across them; only `apply.test.ts` is tagged. |
| S-137 | Partly | Disposable email domains are blocked at sign-up | `employer-signup.ts:513` `blockDisposableEmails` (`employer-signup-rules.test.ts`) covers employer sign-up only. Seeker registration through `account-auth.ts` has no disposable-domain check. |
| S-138 | Partly | Uploaded logos, covers, CVs and PDFs are only reachable by the right people | CV links are signed and expire (`application-endpoints.ts`, S-366). `Media.ts` allows public read, which suits logos and covers; whether job PDFs and other private files need tighter rules was not audited. |
| S-139 | Partly | No secret is committed, logged or exposed to the public site | Secrets are Worker secrets by convention (`.dev.vars.example`, `dev-vars-example.test.ts`). No log-scrubbing or bundle-scan test. |
| S-140 | Missing | An hourly job expires jobs that reached their close date | No expiry task on main. PR #154 adds it and is stacked on #121. Listings already hide expired jobs by date. |
| S-141 | Missing | An employer gets expiry reminders at the configured days before close | Reminders are in #154 only. |
| S-143 | Built | Retention jobs delete applications, form submissions and email logs after their configured periods | Applications (S-300..S-303, `retention.ts`), forms (S-322, `forms.ts`), email log (S-184). |
