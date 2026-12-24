# Help screenshots (PJ-113)

Finished-screen captures for the site manager how-to (`/admin/help`). Each guide in
`../help-content.ts` names its file in `screenshot.src`; `index.ts` imports the files as assets
(only `HelpView.tsx` imports it, so the `payload` CLI never loads a PNG) and the view renders
them with the guide's `screenshot.alt` as alt text. A guide with an empty `src` shows a labelled
placeholder, and `helpCoverage()` lists it as owed.

| File | Screen | Captured as |
| --- | --- | --- |
| `jobs.png` | A pending job: organisation, status, Approve and publish, Reject, Invoice organisation. | site manager |
| `organisations.png` | The “Public page” section: listing requested, approved, page enabled. | site manager |
| `orders.png` | An order: organisation, plan, status and the invoice link (captured before a Xero sync, so it reads “Open invoice”). | site manager |
| `credits.png` | The credit ledger (adjustments with notes). | platform staff: not in a site manager's menu by default |
| `coupons.png` | A coupon: code, discount type, amount, maximum uses. | site manager |
| `pages.png` | The Pages list. | site manager |
| `alerts.png` | The Alert subscriptions list with confirmation state. | site manager |
| `reports.png` | The Reports page: report, date range, field checkboxes, “Download CSV”. | site manager |
| `analytics.png` | Site settings for one tenant. The dashboard traffic panel is not captured: `payload-cloudflare-analytics` is not registered in `apps/cms` yet (launch gap L-11). | platform staff (as a site manager the menu link redirected to the dashboard) |
| `privacy.png` | A user screen with “Remove personal data”. | site manager |
| `emails.png` | A new email template with the variable picker. | platform staff: not in a site manager's menu by default |

Rules:

- Demo data only. No real organisation, person, order or email address.
- Keep the admin chrome (tenant selector, status, buttons) in frame: managers match what they see.
- Re-capture when a screen changes enough that the guide's steps no longer match.

How these were captured (1280x900, Chromium via Playwright), against a throwaway database:

```bash
# database whose name ends in _e2e, e.g. help_e2e on localhost
pnpm --filter cms payload migrate
SEED_TENANTS_CONFIRM=1 pnpm --filter cms seed:tenants
E2E_SEED_CONFIRM=1 pnpm --filter cms seed:e2e out.json   # plans, a super admin
# demo organisation, pending job, invoiced order, ledger rows, coupon, alert subscriber,
# a site manager (tenant-admin) and an employer user, then:
pnpm --filter cms build && pnpm --filter cms exec vite preview --port 8902
# sign in as the site manager (or as the super admin for the platform-only screens) and screenshot each screen.
```
