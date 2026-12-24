import { DEFAULT_PAYLOAD_JOBS_SLUGS, type PayloadJobsCollectionSlugs } from '../slugs'

/**
 * Site manager how-to content (PJ-113, S-399).
 *
 * Pure data on purpose: the server view, the client view, the dashboard link and the tests all
 * read the same sections, so a renamed collection (PJ-80) changes every link at once and the
 * wording lives in one place. Tenant-neutral: no site name, currency, sender or domain is
 * hard-coded; collection names come from the host's resolved slugs and the admin route from the
 * host config. Screenshots are captures of a throwaway demo tenant, kept in `screenshots/` and named by
 * `screenshot.src`; never a stock or live-tenant image. See `screenshots/README.md`.
 */

/** Admin path of the help page, relative to the admin route (matched by Payload's custom views). */
export const HELP_VIEW_PATH = '/help'

export type HelpScreenshot = {
  /** What the screenshot shows; becomes the alt text. */
  alt: string
  /** File name in the package's `screenshots/` folder (see `screenshots/index.ts`). Empty while a capture is owed. */
  src: string
}

export type HelpSection = {
  /** Steps, in order. Plain sentences an admin can follow on the finished screens. */
  steps: string[]
  /** Guide title, e.g. "Jobs". */
  title: string
  /** Short intro line shown under the title. */
  intro: string
  links: { label: string; slug?: string }[]
  screenshot?: HelpScreenshot
  /** Optional tip; `note` also goes here when there is no tip. */
  tip?: string
}

/** Resolved collection slugs plus the host collections a tenant guide may link to. */
export type HelpSlugs = PayloadJobsCollectionSlugs & {
  alertRunsSlug?: string
  alertSubscriptionsSlug?: string
  documentsSlug?: string
  emailLogSlug?: string
  emailTemplatesSlug?: string
  mediaSlug?: string
  usersSlug?: string
}

const section = (value: HelpSection): HelpSection => value

/**
 * The ten guides PJ-113 names, in the order a new site manager meets them: the daily queue
 * first (jobs and organisation pages), then money, then site content, then people and privacy.
 */
export const helpSections = (slugs: Partial<HelpSlugs>): HelpSection[] => {
  const s = { ...DEFAULT_PAYLOAD_JOBS_SLUGS, ...slugs }
  const media = s.mediaSlug ?? 'media'
  const documents = s.documentsSlug ?? 'documents'
  const users = s.usersSlug ?? 'users'
  const emailTemplates = s.emailTemplatesSlug ?? s.emailTemplates
  const emailLog = s.emailLogSlug ?? s.emailLog
  const alerts = s.alertSubscriptionsSlug ?? 'alert-subscriptions'
  const alertRuns = s.alertRunsSlug ?? 'alert-runs'

  return [
    section({
      title: 'Jobs',
      intro: 'Post a job for an organisation, then approve or reject what employers submit.',
      steps: [
        'Open Jobs in the left menu and choose Create. Most managers instead review what employers submitted — posting on an organisation’s behalf follows the same fields.',
        'Pick the organisation first. Fill in title, description, type, categories, location and salary, then the closing date. Documents are the PDF job description, if your site uses one.',
        'Check the organisation and the tenant at the top match the site you are working in. If the tenant is wrong, stop — a job saved on the wrong site is not visible on this one.',
        'Save as a draft while you work. To queue it for approval, set Status to Pending. To publish a job on the spot, use Approve on the job screen (see below) rather than typing Published by hand.',
        'When you post for an organisation, use “Invoice organisation” on the draft or pending job: pick the plan and closing date, and the order and invoice are raised for the organisation exactly as if it had posted the job itself. It is offered once, and only to site managers — an editor can make the job but not bill it.',
        'Open the dashboard’s Pending jobs list, or filter Jobs by Status = Pending. Open a job to read it.',
        'Approve with “Approve and publish” on the job screen. The job goes live, and the employer is emailed once. Approving can also mark a reliable organisation as trusted, if your site is set up that way.',
        'To reject, use Reject next to Approve on the job screen. Write a reason — it is required, and the employer reads it on their dashboard. The job goes back to Draft, so the employer can edit and resubmit it. Do not delete it.',
        'To withdraw a job for good, set its status to Cancelled instead, and tell the employer why. A job cancelled before it was published returns any credit spent on it.',
        'To end a live job early, set its status to Expired, or use End early where your site offers it. Relisting an expired job moves it back to Published.',
      ],
      links: [
        { label: 'Jobs', slug: s.jobs },
        { label: 'Organisations', slug: s.organisations },
        { label: 'Documents', slug: documents },
      ],
      screenshot: {
        alt: 'A pending job open in the admin, with the organisation, status and the Approve and publish, Reject and Invoice organisation buttons.',
        src: 'jobs.png',
      },
      tip: 'The dashboard counts pending, live and ended jobs for the tenant shown in the tenant selector. If a count looks wrong, check which tenant is selected first.',
    }),
    section({
      title: 'Organisation pages',
      intro: 'Approve an organisation, and decide when its public page may go live.',
      steps: [
        'Open Organisations and filter for the employer. “Listing requested” means the owner has asked for a public page; you will also get an email.',
        'Read the profile the owner filled in. Fix typos in the admin if the owner cannot, or ask them to correct it.',
        'Tick Approved when the organisation may publish jobs. Unticked, its jobs cannot go live.',
        'When the site requires approval (the usual setting), tick Page enabled as well to put the public page and directory entry live. If your site lets owners publish sooner, they switch their own page on — you still approve the organisation.',
        'Clear “possible duplicate” only after merging or ruling out a duplicate. A flagged organisation cannot have a public page; use Merge organisations on the old record to move its jobs, members, orders and credits, then clear the flag on the survivor.',
        'To take a page down, untick Page enabled. The organisation and its jobs stay; only the public page and directory entry disappear.',
      ],
      links: [{ label: 'Organisations', slug: s.organisations }],
      screenshot: {
        alt: 'The Public page section of an organisation, showing listing requested, approved and page enabled.',
        src: 'organisations.png',
      },
    }),
    section({
      title: 'Orders and invoices (Xero)',
      intro: 'Follow an order from submission to invoice. Xero sync failures retry safely; they never duplicate.',
      steps: [
        'Open Orders to see every order for the selected tenant, newest first. The dashboard lists the most recent ones with organisation, status and total, and an Overdue invoices list for Xero invoices that are past their due date and unpaid (when your site syncs invoices).',
        'Overdue invoices show the date they became overdue. Chase the organisation for payment. The list shows the oldest ten; the entry leaves it once the order is no longer an unpaid invoice.',
        'Open an order to check the lines, coupon, credit used and total. Amounts are stored in minor units with the site’s currency, so they always add up exactly.',
        'When your site sends invoices through Xero, use “Open invoice in Xero” at the top of the order to see the invoice (sites that do not use Xero show “Open invoice”). The link asks Xero for the invoice when it is first opened.',
        'If an invoice failed to sync, do not create a replacement by hand. The order records the failure and retries on its own, exactly once. Re-open the order later to see the result.',
        'An order refused by Xero, or a total that does not match, waits for a person: read the message on the order, fix the cause, then let the retry run again.',
        '“Waiting for purchase” on a job means the order is waiting for the organisation owner to approve buying — it is not a moderation queue.',
      ],
      links: [{ label: 'Orders', slug: s.orders }],
      screenshot: {
        alt: 'An order open in the admin, with its organisation, plan, status and the invoice link at the top (“Open invoice in Xero” once the invoice is synced).',
        src: 'orders.png',
      },
      tip: 'Money mistakes are fixed with a new order or a credit adjustment, never by editing an order’s total by hand.',
    }),
    section({
      title: 'Credits',
      intro: 'Job packs become credits. The ledger is the balance: every movement is a row that never changes.',
      steps: [
        'Open the organisation and check its history, or open Credit ledger and filter by organisation. The ledger sits in the platform admin menu; it shows in a site manager’s menu only when your site adds it. The balance is the sum of its rows — there is no separate balance to edit.',
        'A pack order grants its credits once, when the order is paid (or at checkout, if your site grants early). Cancelling a pending job that spent a credit returns it, once.',
        'To correct a mistake, create an adjustment: a positive number adds credits, a negative number takes them away. Always write a note saying why — adjustments need one.',
        'Never edit or delete a ledger row. If a row looks wrong, add an adjustment; the history stays honest and auditable.',
        'Credits do not expire on this platform. If an organisation says a credit “ran out”, check the ledger for the spend against the posting job.',
      ],
      links: [
        { label: 'Credit ledger', slug: s.creditLedger },
        { label: 'Organisations', slug: s.organisations },
      ],
      screenshot: {
        alt: 'The credit ledger for one site: each credit movement with its organisation, reason, amount and note.',
        src: 'credits.png',
      },
    }),
    section({
      title: 'Coupons',
      intro: 'Percentage and fixed-amount codes. A coupon applies after credits, exactly once per order.',
      steps: [
        'Open Coupons and choose Create. Enter the code exactly as employers will type it.',
        'Choose the discount type — percentage or a fixed amount in the site’s currency — then the amount (whole minor units for money).',
        'Switch Active on only when the code may be used. Set a maximum number of uses if the offer is limited; leave it empty for unlimited.',
        'To pause an offer, switch Active off. To end it for good, do not delete it if orders already use it — turn it off and keep the record.',
        'Check use counts here before promising the same code again. A code already used on an order cannot be applied twice to that order.',
      ],
      links: [{ label: 'Coupons', slug: s.coupons }],
      screenshot: {
        alt: 'A coupon with its code, discount type, amount, active switch and maximum uses.',
        src: 'coupons.png',
      },
    }),
    section({
      title: 'Pages, blocks and menus',
      intro: 'The site’s own pages, built from blocks, and one menu per location.',
      steps: [
        'Open Pages and choose the page, or Create for a new one. Title and URL slug are required; keep the slug short and stable — sharing and search engines remember it.',
        'Build the page in Layout by adding blocks: hero, text, cards, call-to-action, FAQ, banner, form or map. Reorder blocks by dragging; remove a block you no longer need.',
        'System pages (home, and the pages the site reserves) keep their addresses. Unpublish a system page instead of deleting it — deleting one is refused.',
        'Save as a draft, preview if your site offers it, then publish with the admin’s Publish action. Check the live page before linking to it.',
        'Open Menus for the top, primary and footer menus. Each location has one menu per site; open it and reorder its items to the order you want.',
        'A menu item links to one of this site’s pages, or to a web address. An item with no link, or a page from another site, is refused — fix the item rather than forcing it.',
        'The privacy and terms pages start as drafts with placeholder text. Replace the text, publish them, and check the footer links on any public page.',
      ],
      links: [
        { label: 'Pages', slug: s.pages },
        { label: 'Menus', slug: s.menus },
      ],
      screenshot: {
        alt: 'The Pages list for a site, showing each page’s title, slug and role.',
        src: 'pages.png',
      },
      tip: 'Public pages ship no client JavaScript. If a block looks broken on the live site but fine here, hard-refresh before changing anything.',
    }),
    section({
      title: 'Job alerts',
      intro: 'Subscribers confirm by email; the digest sends itself. Your job is the exceptions.',
      steps: [
        'When the alerts add-on is on for your site, open Alert subscriptions in the menu to see who receives digests and whether each one is confirmed. If it is not in your menu, your site has not added it for site managers: ask a super admin.',
        'An unconfirmed subscription has not clicked the email link yet. Do not confirm it for them — only the subscriber’s own click counts.',
        'Where Alert runs is in your menu, check the digest run log when employers report missing alerts: it shows when the last digest ran for this site.',
        'If a subscriber asks to stop, they can use the unsubscribe link in every alert email. Removing a person entirely (next guide) also deletes their subscriptions.',
        'A hard bounce or complaint suppresses the address for this site. It is listed with the email log; deleting that row lifts the block. Other sites are not affected.',
      ],
      links: [
        { label: 'Alert subscriptions', slug: alerts },
        { label: 'Alert runs', slug: alertRuns },
        { label: 'Email log', slug: emailLog },
      ],
      screenshot: {
        alt: 'The Alert subscriptions list, showing each subscriber and whether they have confirmed.',
        src: 'alerts.png',
      },
    }),
    section({
      title: 'Reports',
      intro: 'Download CSVs for jobs and orders by month, and for job views.',
      steps: [
        'Open Reports in the admin (the Reports link in this guide, or the page address ending /reports). If it says no reports are available, reports are switched off for this site — ask a super admin.',
        'Choose “Jobs and orders by month” or “Job views”, set From and To dates, and tick the fields you need. At least one field must be ticked.',
        'Download CSV. The file contains exactly the ticked columns for the selected tenant and date range; the end date is included.',
        'Job views reports include imported legacy views, so totals will not start at zero.',
        'A site manager only ever downloads their own sites’ rows. A super admin picks the tenant in the tenant selector.',
        'Open the file in a spreadsheet to report or reconcile. Formula-like text is defused, so applicant names cannot become spreadsheet formulas.',
      ],
      links: [{ label: 'Reports', slug: 'reports' }],
      screenshot: {
        alt: 'The Reports page with a report chosen, a date range and field checkboxes, above Download CSV.',
        src: 'reports.png',
      },
    }),
    section({
      title: 'Site settings and analytics',
      intro: 'Your site’s name, logo and footer. Traffic numbers are not on the dashboard yet.',
      steps: [
        'Open Site settings for this tenant’s name, logo, footer, language, currency and header banner. Changes appear on the public site; there is no separate publish step.',
        'Check the tenant (top of the admin) before saving — site settings belong to one site only, and another site’s settings never change.',
        'Plans, coupons, locations and taxonomies sit beside site settings in the menu: the lists behind every job form and checkout.',
        'The dashboard does not show a traffic panel yet: Cloudflare traffic analytics is not part of this admin until the add-on is registered. When it is, it will show visits, page views, top pages and referrers for the last 7 or 30 days, and this guide will gain a capture of it.',
        'Until then, the Job views report (see Reports) is the place for how often jobs are viewed.',
        'Media and Documents in the menu are this site’s uploads (logos, covers and PDF descriptions). Use folders to keep them tidy; deleting a file still used by a job or organisation is refused.',
      ],
      links: [
        { label: 'Site settings', slug: s.siteSettings },
        { label: 'Plans', slug: s.plans },
        { label: 'Media', slug: media },
      ],
      screenshot: {
        alt: 'Site settings for one tenant: site name, logo, tagline, footer text and header banner.',
        src: 'analytics.png',
      },
    }),
    section({
      title: 'Privacy and deletion requests',
      intro: 'When a person asks to be forgotten: remove their personal data. Orders keep an anonymised reference.',
      steps: [
        'Find the person under Users. Read the request first — a deletion request covers the profile, applications and files, and alert subscriptions.',
        'On the user screen, use “Remove personal data” and confirm. The name, email and phone go, applications and CVs are deleted, and alert subscriptions on your sites are removed.',
        'The record keeps the same id with a non-personal address and cannot sign in. Orders and invoices still point at that id, so totals still reconcile.',
        'A site manager can only do this for people who belong to their own sites alone, and it removes data on their sites only. Anything wider needs a super admin / platform support.',
        'Never hard-delete a user. Hard deletion is refused — anonymisation is the supported path, and running it twice removes nothing the second time.',
        'Do not paste the person’s details into tickets, emails or screenshots. If a removal fails, stop and escalate with the user id only.',
      ],
      links: [{ label: 'Users', slug: users }],
      screenshot: {
        alt: 'A user screen with the Remove personal data button.',
        src: 'privacy.png',
      },
      tip: 'Email templates and the email log are also site-manager areas: templates are per site, and the log records status without message bodies. Suppress only through the log’s own controls.',
    }),
    section({
      title: 'Emails (quick reference)',
      intro: 'Templates are per site. Switch off a copy here; the employer’s own email still goes.',
      steps: [
        'Open Email templates to edit the wording for this site, using the variable chips the screen offers. Keep the subject fields’ placeholders intact. Email templates and the log sit in the platform admin menu; they show in a site manager’s menu only when your site adds them.',
        'Each job, order and organisation email can be switched off per site. A failed checkout never sends an email.',
        'Open Email log to filter by status — sent, delivered, bounced, failed or complained — and see the last 30 days’ numbers. Recipients are masked over time; no message body is stored.',
        'Look here first when someone says “I never got the email”: check the status, then the suppression list if the address bounced.',
      ],
      links: [
        { label: 'Email templates', slug: emailTemplates },
        { label: 'Email log', slug: emailLog },
      ],
      screenshot: {
        alt: 'A new email template: choose the event, then write the subject and body with the variable chips.',
        src: 'emails.png',
      },
    }),
  ]
}

/** Anchor id for a section title, used by the contents list and the dashboard link. */
export const helpSectionID = (title: string): string =>
  `help-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`

/** Every guide title plus the screenshots it still needs (empty src = placeholder). */
export const helpCoverage = (slugs: Partial<HelpSlugs>): string[] =>
  helpSections(slugs).flatMap((entry) => [
    entry.title,
    ...(entry.screenshot?.src ? [] : [`${entry.title}: screenshot`]),
  ])
