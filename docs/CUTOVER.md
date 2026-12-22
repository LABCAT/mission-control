# Cutover runbook: vanuatuwok.vu from WordPress to mission-control (PJ-73)

> **DRAFT.** Written before the staging run (PJ-72). It is finalised after that run: commands, timings and the
> go/no-go thresholds below must be confirmed against what the staging run actually did. Anything marked
> **[unverified]** could not be checked from the repository when this draft was written.

This runbook is executed by the founder (PJ-74). Decommissioning the old servers is PJ-75 and is not covered here.
No secrets belong in this file: name a secret, never paste it.

Sources: the PJ-73 task brief and its binding decisions (D1 tasks table), `AGENTS.md`, `docs/INFRA.md`,
`docs/migration/EMAIL-DELIVERABILITY.md`, and the open PRs listed in the founder checklist.
`docs/migration/STATUS.md` (the decision log the brief points to) is **not on `main`** [unverified]; the
decisions below are copied from the brief, so recheck them against STATUS.md before finalising.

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
   - create Turnstile keys for the vwok forms (apply, sign-up, alert, contact);
   - set the secrets and variables: email binding or SMTP OAuth secrets, `TURNSTILE_SECRET_KEY`,
     `EMAIL_REDIRECT_TO` for non-production, `ENVIRONMENT=production` for production only.
3. **Email events queue** (`docs/migration/EMAIL-DELIVERABILITY.md`, PJ-107, merged): create `mc-email-events`,
   point the sending domain's event subscription at it, uncomment the `queues` block in `apps/cms/wrangler.jsonc`,
   deploy, send a test email and check the log row moves from `sent` to `delivered`. Only needed if Cloudflare Email
   Sending is the transport [unverified whether it is].
4. **Shared `CONTENT_CACHE` KV namespace id** (PR #121, PJ-41, open). Both `CONTENT_CACHE` bindings
   (`apps/cms/wrangler.jsonc` and `apps/vwok/wrangler.jsonc`) have no `id`. Supply **one** namespace id and set it on
   both before the production deploy; otherwise the CMS cache bumps never reach the site and pages fall back to a
   5-minute TTL. Note the id on PR #121. **[unverified]** whether PR #121 has merged by launch; its latest review
   state is mixed (an earlier pass, then a blocked review on a later head about tracking parameters in the cache
   key).
5. **Review PR #134** (PJ-105, share images, open). Its review says it needs runtime evidence (a smoke check of
   `/og/home.png` and a job and organisation image). Decide whether to require that before launch.
6. **Open schema PRs and their migrations.** These PRs carry `needs-migration` (no migration yet, by design):
   #154 (PJ-52), #153 (PJ-66), #152 (PJ-29), #151 (PJ-48), #143 (job actions). #150 (PJ-83) is labelled `migration`
   and is merged by the founder. As each is next to merge, have its migration generated on top of the latest `main`
   in its own commit, check up/down/up, switch the label to `migration`, and merge. Never run migrations against
   Neon by hand: releases do that. **[unverified]** which of these are in the launch scope; all of them are open
   today.
7. **Xero app and the YCV connection** (PJ-59, backlog, high). Create the Xero app, connect the YCV organisation
   to the demo company first (staging run, PJ-72), then the real company on the day. 71 legacy users already carry
   an `xero_contact_code`.
8. **Confirm who uses the RSS feeds and the weekly newsletter** (PJ-116, backlog). Check Zapier, ask YCV how the
   newsletter is sent, optionally check the server access logs. This decides whether RSS (PJ-122) is built or the
   plan wording is changed; settle it before launch so no feed URL breaks.
9. **Firewall legacy MySQL port 3306** (brief: it is open to the internet). The import reads MySQL over an SSH tunnel
   through the web server, so the port can be closed. **[unverified]** when this should happen relative to the final
   import: close it after the last import run.
10. **Cloudflare Access gate** (PJ-95, backlog): protects the preview and pre-launch hostnames; remove it from the
    public hostname at launch (runbook step 9).
11. **Wait for stable releases** of Payload 4 and TanStack Start (brief: go-live waits for both). **[unverified]**
    current versions: the repo pins a Payload 4 beta.
12. **Approve the Neon production reset** on the day (no real data is in production yet).

Not verified from the repo or D1 and therefore not listed as steps: the Workers/Neon plan limits, the CMS admin
hostname, who holds the registrar/DNS login.

## Go / no-go list (decide the day before)

All must be true. Record the answers; any "no" is a no-go.

- [ ] PJ-72 staging run done with the Xero demo company and real email; its findings fixed.
- [ ] PJ-65..PJ-68 import reports read and counts reconciled (PJ-68 verification report, legacy vs new). PJ-66 and PJ-68
      are still in progress at the time of this draft.
- [ ] PJ-70 URL parity crawler run against staging with no unexplained missing URLs (the crawler is marked done in
      D1; its command is not on `main` [unverified]).
- [ ] Founder checklist items 1-12 above done or consciously deferred.
- [ ] `CONTENT_CACHE` id set on both Workers.
- [ ] `main` is green (`pnpm typecheck && pnpm lint && pnpm test && pnpm --filter cms build`, Migration round-trip).
- [ ] Rollback understood: DNS can be pointed back at the droplet, which stays powered on until PJ-75.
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
7. **Final import** (**agent runs, founder watches**): the importer reads legacy MySQL 8.0.37 over an SSH tunnel
   through the web server, with no changes to the legacy database; uploads (about 4.6 GB) go to R2. Run the full
   import for the `vwok` tenant, dry run first, then for real (`pnpm wp-import all --tenant <slug>`, see
   `packages/payload-wp-import/README.md`; media with `pnpm wp-import-media`). Run the "sync" form if PJ-121 provides
   one [unverified].
8. **Verify** before touching DNS: compare the PJ-68 report (legacy vs new counts), run the PJ-70 URL parity crawler
   against the new site, spot check a job, an organisation, a login with a legacy password, an apply, and a
   checkout/Xero invoice on the real company.
9. **Go live** (**founder**): point `vanuatuwok.vu` DNS (on Cloudflare) at the `mc-vwok` Worker; remove the Cloudflare
   Access gate from the public hostname (PJ-95). **Silent cutover**: no launch email and no sign-in notice.
10. Confirm email works: send one real email from the production tenant (SPF/DKIM pass).

### Monitor for 48 hours
11. UptimeRobot on each site plus the CMS `/admin` and `/health` check; Cloudflare Workers Logs; re-run the crawler
    after 24 h; watch Xero invoices and email delivery (`GET /api/email-log/deliverability?days=30`).
    **[unverified]** whether UptimeRobot monitors exist yet.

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
