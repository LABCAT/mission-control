# Cutover runbook: vanuatuwok.vu from WordPress to mission-control (PJ-73)

> **DRAFT.** Written before the staging run (PJ-72). It is finalised after that run: commands, timings and the
> go/no-go thresholds below must be confirmed against what the staging run actually did. Anything marked
> **[unverified]** could not be checked from the repository when this draft was written.

This runbook is executed by the founder (PJ-74). Decommissioning the old servers is PJ-75 and is not covered here.
No secrets belong in this file: name a secret, never paste it.

Sources: the PJ-73 task brief and its binding decisions (D1 tasks table), `AGENTS.md`, `docs/INFRA.md`,
`docs/BACKUPS.md`, `docs/migration/EMAIL-DELIVERABILITY.md`, `docs/migration/VERIFICATION.md`,
`packages/payload-wp-import/README.md`, `tools/url-parity/README.md`, and the PRs named in the founder checklist.
Last checked against `main` at `1d04d66` (25 Dec 2026): every PR state below was read from GitHub at that time. PR states go stale, so recheck any "open" below with `gh api repos/LABCAT/mission-control/pulls/<n>` before relying on it.
`docs/migration/STATUS.md` (the decision log the brief points to) is still **not on `main`** [unverified]; the
decisions below are copied from the brief, so recheck them against STATUS.md before finalising. Ticket states
(PJ-59, PJ-95, PJ-96, PJ-97, PJ-116) come from the Daruma board and could not be re-read from the repository.

## Owners

- **Founder**: anything that spends money, touches production secrets, DNS, Neon production, firewalls, or deletes data.
- **Agent**: preparing and running checks that read only (crawler, reports), and writing docs/PRs.

## Founder checklist: do these before launch, in this order

Plain list of what only the founder can do. Each item names where it came from.

1. **Decide the platform brand and the CMS admin domain** (PJ-97, backlog). Needed before the admin hostname and
   email sender names are final.
2. **Email sending domain and Turnstile** (PJ-96, backlog; PJ-03 is the same work). Per the 19 Nov note on PJ-96:
   - confirm SPF/DKIM for `ycv.vu` (SPF needs `include:_spf.google.com`); publish SPF/DMARC for `vanuatuwok.vu`
     only if the site sends as that domain; onboard `vanuatuwok.vu` to Cloudflare Email Sending only if the tenant
     switches transport;
   - choose the transport per tenant (PJ-131, merged): Cloudflare Email Sending (default) or the tenant's own SMTP
     with Google OAuth2 or a password, entered by a super admin in the admin (`docs/LAUNCH-GAPS.md` L-7);
   - create Turnstile keys for the vwok forms (apply, sign-up, alert, contact);
   - set the secrets and variables: email binding or SMTP OAuth secrets, `TURNSTILE_SECRET_KEY`,
     `EMAIL_REDIRECT_TO` for non-production, `ENVIRONMENT=production` for production only.
3. **Email events queue** (`docs/migration/EMAIL-DELIVERABILITY.md`, PJ-107, merged): create `mc-email-events`,
   point the sending domain's event subscription at it, uncomment the `queues` block in `apps/cms/wrangler.jsonc`,
   deploy, send a test email and check the log row moves from `sent` to `delivered`. Only needed if Cloudflare Email
   Sending is the transport [unverified whether it is].
4. **Shared `CONTENT_CACHE` KV namespace** (PR #121, PJ-41, **merged**). `apps/cms/wrangler.jsonc` and
   `apps/vwok/wrangler.jsonc` now carry the same namespace id (`mission-control-content-cache`), so cache bumps
   reach the site. Nothing to supply. **[unverified]** that the namespace exists in the production Cloudflare
   account: check on the staging run. Without it pages fall back to a 5-minute TTL.
5. **Share images** (PR #134, PJ-105, **merged**). It merged still labelled `review:needs-evidence`: no smoke
   check of `/og/home.png` and a job and organisation image on a deployed Worker is recorded. Do it on the
   staging run, and confirm the vwok Worker's share-image binding (see `apps/vwok/wrangler.jsonc`) exists in
   production.
6. **Schema PRs and their migrations: all merged.** #143 (job actions), #150 (PJ-83), #151 (PJ-48), #152 (PJ-29),
   #153 (PJ-66) and #154 (PJ-52) have merged with their migrations; `apps/cms/src/migrations` holds later ones too
   (the latest, `20261225_200537_backup_runs`, is PJ-114). No `needs-migration` PR was in scope when this was checked. Any schema PR opened later follows "Migration last" in `AGENTS.md`. Never run
   migrations against Neon by hand: releases do that.
7. **Xero app and the YCV connection** (PJ-59, backlog, high). Create the Xero app, connect the YCV organisation
   to the demo company first (staging run, PJ-72), then the real company on the day. The brief says 71 legacy users
   already carry an `xero_contact_code` **[unverified]**: the repository does not state the number.
   `paymentSync` on `payloadJobsXero` stays off in `apps/cms` until Xero is really connected
   (`docs/LAUNCH-GAPS.md` L-11): the founder decides when to switch it on.
8. **Confirm who uses the RSS feeds and the weekly newsletter** (PJ-116, backlog). Check Zapier, ask YCV how the
   newsletter is sent, optionally check the server access logs. This decides whether RSS (PJ-122) is built or the
   plan wording is changed; settle it before launch so no feed URL breaks. The RSS feed plugin (PJ-122, PR #209) is
   **open, not merged**.
9. **Off-site backups** (PJ-114, PR #207, **merged**). Off and harmless until the founder sets the `BACKUP_*`
   secrets on `mc-cms` (Backblaze B2 or another S3 bucket on a different provider, plus an encryption key kept
   outside this system), runs "Back up now" at `/admin/backups`, and rehearses a restore. Steps and cost:
   `docs/BACKUPS.md`. Set it up before the final import so the first real data is covered.
10. **Firewall legacy MySQL port 3306** (brief: it is open to the internet). The import reads MySQL over an SSH tunnel
   through the web server, so the port can be closed. **[unverified]** when this should happen relative to the final
   import: close it after the last import run.
11. **Cloudflare Access gate** (PJ-95, backlog): protects the preview and pre-launch hostnames; remove it from the
    public hostname at launch (runbook step 9).
12. **Wait for stable releases** of Payload 4 and TanStack Start (brief: go-live waits for both). **[unverified]**
    current versions: `apps/cms` pins `payload` `4.0.0-beta.7` (a beta); the TanStack Start version was not checked.
13. **Approve the Neon production reset** on the day (no real data is in production yet).

Not verified from the repo or D1 and therefore not listed as steps: the Workers/Neon plan limits, the CMS admin
hostname, who holds the registrar/DNS login.

## Go / no-go list (decide the day before)

All must be true. Record the answers; any "no" is a no-go.

- [ ] PJ-72 staging run done with the Xero demo company and real email; its findings fixed.
- [ ] PJ-65..PJ-68 import reports read and counts reconciled: run `pnpm wp-verify --tenant vwok` (legacy vs new; exit 0
      means every entity matches, see `docs/migration/VERIFICATION.md`). The importers, including alerts and saved
      jobs (PJ-66), and the verification report are on `main`. PJ-69 (full import into Neon dev, founder gate)
      **[unverified whether done]**.
- [ ] PJ-70 URL parity crawler run against staging with no unexplained missing URLs. It is on `main`
      (`tools/url-parity`): `node --experimental-strip-types tools/url-parity/src/cli.ts --sitemap
      https://vanuatuwok.vu/sitemap_index.xml --target <staging url> --map <redirects.json> --out
      url-parity-report.csv` (flags and result codes in `tools/url-parity/README.md`; exits 1 on any failure). The
      redirect table the site serves is `apps/vwok/src/legacy-crawl.json` (PJ-42). **[unverified]** how to produce
      the `--map` file from it; settle on the staging run.
- [ ] Founder checklist items 1-13 above done or consciously deferred.
- [ ] `CONTENT_CACHE` namespace exists in production (both Workers already commit the same id; item 4).
- [ ] The PJ-71 Playwright journey (merged, #176) passes in CI on `main`.
- [ ] `main` is green (`pnpm typecheck && pnpm lint && pnpm test && pnpm --filter cms build`, Migration round-trip).
- [ ] Rollback understood: DNS can be pointed back at the droplet, which stays powered on until PJ-75.
- [ ] Off-site backups running and one restore rehearsed (founder checklist item 9).
- [ ] Stable Payload 4 and TanStack Start releases in place.

## Runbook

### T minus 1 week
1. Lower the TTL on the `vanuatuwok.vu` DNS records in Cloudflare (**founder**) so a rollback propagates quickly.
   **[unverified]** which records.
2. Announce the content freeze to YCV staff (**founder**): no edits on WordPress from the freeze start.

### Day before
3. Squash **mission-control's** migrations (not orbit's) into one baseline migration after orbit's latest
   (**agent prepares on a branch, founder merges**). Never squash after go-live. Check up/down/up locally.
   The mechanics follow `AGENTS.md` "Schema changes and migrations". **[unverified]** exact squash procedure; confirm
   it in the staging run.
4. Confirm the go/no-go list above.

### Cutover day
5. **Freeze** WordPress (**founder**): stop posting, orders and sign-ups on the legacy site.
6. **Reset Neon production** and apply the baseline (**founder approves; released through the normal release, never by
   hand against Neon**). Production has no real data yet.
   `apps/cms/src/migrations` already holds many mission-control migrations, and more may land before launch (for
   example if the open RSS PR #209 changes the schema): squash only after the last schema change.
7. **Final import** (**agent runs, founder watches**): the importer reads legacy MySQL 8.0.37 over an SSH tunnel
   through the web server, with no changes to the legacy database; uploads (about 4.6 GB) go to R2. Run the full
   import for the `vwok` tenant, dry run first, then for real (`pnpm wp-import all --tenant <slug>`, see
   `packages/payload-wp-import/README.md`; media with `pnpm wp-import-media --tenant <slug> --source <copy of
   uploads> (--target-dir <dir> | --r2-local)`, which needs a **copy** of `wp-content/uploads`, never the live
   server). If data was imported earlier, `pnpm wp-import sync --tenant <slug> --dry-run` (PJ-121, on `main`)
   brings it up to date: it overwrites mapped fields, reports removals but only applies them with
   `--apply-deletions`, and does not cover media. **[unverified]** how uploads reach the production R2 bucket: the
   README documents only local targets.
8. **Verify** before touching DNS: run `pnpm wp-verify --tenant <slug>` (PJ-68, legacy vs new counts), run the PJ-70 URL parity crawler
   against the new site, spot check a job, an organisation, a login with a legacy password, an apply, and a
   checkout/Xero invoice on the real company.
9. **Go live** (**founder**): point `vanuatuwok.vu` DNS (on Cloudflare) at the `mc-vwok` Worker; remove the Cloudflare
   Access gate from the public hostname (PJ-95). **Silent cutover**: no launch email and no sign-in notice.
10. Confirm email works: send one real email from the production tenant (SPF/DKIM pass).

### Monitor for 48 hours
11. UptimeRobot on each site plus the CMS `/admin`; the CMS and each site have a `/health` endpoint (200 when the
    database is reachable, 503 naming the failed check: `apps/cms/src/health.ts`, `apps/vwok/src/health.ts`); Cloudflare Workers Logs; re-run the crawler
    after 24 h; watch Xero invoices and email delivery (`GET /api/email-log/deliverability?days=30`).
    **[unverified]** whether UptimeRobot monitors exist yet. Also check `/admin/backups` shows a good run within
    36 hours (`docs/BACKUPS.md`).

## Rollback

Trigger: any go/no-go item fails after DNS moves, or a severe fault (logins, checkout, data) that is not fixable in
under an hour. **Founder decides.**

1. Point `vanuatuwok.vu` DNS back at the WordPress droplet. It stays powered on until PJ-75; do not start PJ-75 until the
   48 hour monitoring window passes.
2. Re-enable the legacy site for edits only after the founder confirms DNS is back.
3. Anything created on the new site during the window (orders, applications, sign-ups) is **not** moved back
   automatically; export it from the CMS and reapply by hand. **[unverified]** an export procedure.
4. Record why, fix on the new side, and re-run the go/no-go list before trying again.

## To finalise after PJ-72

Replace every **[unverified]** with the result of the staging run, add real timings (import duration, DNS TTL),
and set the go/no-go thresholds for the crawler and the import reports.
