# Help screenshots (PJ-113)

Finished-screen captures for the site manager how-to (`/admin/help`). Each guide in
`../help-content.ts` names the shot it needs in its `screenshot.alt`; until a file lands here the
help view shows a labelled placeholder naming exactly that shot, so nothing is ever mistaken for a
real tenant screen.

Capture list (one per guide, from a **throwaway tenant with demo data — never a live site**):

| File | Screen |
| --- | --- |
| `jobs.png` | A pending job open in the admin: organisation, status and “Approve and publish”. |
| `organisations.png` | The “Public page” section: listing requested, approved, page enabled. |
| `orders.png` | An order open in the admin: lines, total and “Open invoice in Xero”. |
| `credits.png` | Credit ledger filtered to one organisation (added, used, notes). |
| `coupons.png` | A coupon: code, discount type, amount, active switch, maximum uses. |
| `pages.png` | A page layout with blocks in order; or the menus list (one menu per location). |
| `alerts.png` | Alert subscriptions with confirmation state, and the latest alert runs. |
| `reports.png` | Reports page: report chosen, date range, field checkboxes, “Download CSV”. |
| `analytics.png` | Site settings for one tenant, and the dashboard traffic panel (7/30-day toggle). |
| `privacy.png` | A user screen with “Remove personal data” and its confirmation. |
| `emails.png` | An email template with variable chips, and the email log filtered by status. |

Rules:

- Demo data only. No real organisation, person, order or email address; crop out anything personal.
- Keep the admin chrome (tenant selector, status, buttons) in frame — managers match what they see.
- When a capture lands, set its guide’s `screenshot.src` in `help-content.ts` and render an
  `<img src={...} alt={...}>` in `HelpView.tsx` in place of the placeholder box. The alt text is
  already written; keep it.

Suggested capture session (local stack, throwaway database):

```bash
pnpm dev    # admin on the printed localhost URL + /admin
# sign in as a site manager of the demo tenant, run through each guide, capture its screen.
```
