# Off-site backups (PJ-114)

`packages/payload-backups` copies the database and the uploaded files to a bucket on a **different provider** than Cloudflare and Neon, encrypted, every day. It is **off and harmless until you set the secrets below**: with none set no job does anything, nothing is uploaded, and `/admin/backups` just lists what is missing. There are no required variables, no wrangler change and no workflow change.

## What it does

| | |
|---|---|
| When | The Worker's existing hourly cron runs a `backup-tick` task. After `BACKUP_HOUR_UTC` (default 14:00 UTC, early morning in New Zealand) it starts the day's run if none has succeeded today. "Back up now" on the admin page starts one at any time. |
| Database | Every collection and global through the Payload Local API: all locales, relationships as ids, hidden fields (password hash and salt, so sign-ins survive a restore), as gzipped NDJSON in parts of about 4 MB of JSON. Excluded: `payload-*` internals (job queue, locked documents, preferences, KV, migrations) and the run log itself. |
| Files | Every object in the `MEDIA` R2 bucket (media, documents, application CVs). Only new or changed files are copied, each encrypted, to `files/<same key>`. Copies are never deleted when a file is deleted at the source. |
| Encryption | AES-256-GCM in 64 KB chunks, in the Worker, before upload (`crypto.ts`). The destination only ever holds ciphertext, apart from `manifest.json` (counts, object names, key fingerprint: no personal data). |
| Retention | Newest run of each of the last **7 days**, **4 ISO weeks** and **12 months** (UTC) is kept; older run folders are deleted. Only `db/<runId>/` folders of runs recorded in the database are ever deleted; `files/` and anything else in the bucket are never touched. |
| Workers limits | Memory is bounded by one part (about 4 MB of JSON, an 8 MB file chunk). A run saves its cursor in the `backup-runs` table after every part, so one that does not fit in a tick (25 s of work) resumes at the next hourly tick. A small site finishes in one tick; a big one takes several hours. A file bigger than 500 MB is skipped and reported. |
| Alerts | A run that fails three attempts in a row, or finishes `partial` (some files not copied), emails every super admin and `BACKUP_ALERT_EMAIL`. The page shows a warning when there has been no good run for 36 hours. |

Everything goes through the Local API, so a snapshot is not a single instant: a run that spans several ticks can see documents change between collections. The restore tolerates a link to a document deleted meanwhile (it is reported as `dangling`).

**Not in the export:** version history and draft autosaves of versioned collections (a document that was never published is exported as a draft; an unpublished edit on top of a published document lives only in version history and is not), the Payload job queue, KV counters, user preferences, and anything outside Payload. Neon's own point-in-time restore is still the first line of defence for the last few days; this is for the day the Neon project or its account is lost.

## What you have to do (once)

Nothing here is done by the code or by an agent. Do not reuse the Cloudflare account for the destination: the point is a different provider.

1. **Choose the destination.** Any S3-compatible bucket works. The cheapest sensible choice is **Backblaze B2**: create an account at backblaze.com, then *Buckets → Create a Bucket* (private, name e.g. `mc-backups`, default encryption on is fine, our own encryption is on top). Note the bucket's **S3 endpoint** (`https://s3.<region>.backblazeb2.com`) and region (`us-west-004`...).
2. **Create an application key** limited to that bucket with read, write and delete (*App Keys → Add a New Application Key*, "Allow access to Bucket(s)", read and write). Copy the keyID and the application key; B2 shows the key once.
3. **B2 only: keep one version.** On the bucket, *Lifecycle Settings → Keep only the last version of the file*. Without it deleted old backups stay as hidden versions and keep costing money.
4. **Make the encryption key** and store it somewhere that is not this system (password manager plus a printed or offline copy):

   ```bash
   openssl rand -base64 32
   ```

   **If this key is lost the backups cannot be opened, and nobody can recover it.** Do not rotate it casually: runs made with the old key need the old key.
5. **Set the secrets on the production Worker** (`mc-cms`), from `apps/cms`, answering each prompt with the value (never put them in a file, workflow or chat):

   ```bash
   wrangler secret put BACKUP_S3_ENDPOINT         # https://s3.us-west-004.backblazeb2.com
   wrangler secret put BACKUP_S3_BUCKET           # mc-backups
   wrangler secret put BACKUP_S3_ACCESS_KEY_ID
   wrangler secret put BACKUP_S3_SECRET_ACCESS_KEY
   wrangler secret put BACKUP_ENCRYPTION_KEY
   wrangler secret put BACKUP_S3_REGION           # us-west-004 (default is us-east-1; B2 needs its own)
   ```

   Optional: `BACKUP_S3_PREFIX` (folder in the bucket, default `mission-control/`), `BACKUP_ALERT_EMAIL` (an extra address; super admins always get the email), `BACKUP_HOUR_UTC` (0 to 23). The first five are all required together; with any missing the backups stay off. Worker Previews have no secrets, so they never back up.
6. **Check it.** Sign in as a super admin, open `/admin/backups`, press **Back up now**, and wait for the run to show `succeeded`. In the B2 bucket you should see `mission-control/db/<runId>/manifest.json`, the encrypted parts and `mission-control/files/...`.
7. **Rehearse a restore** once, into a scratch database, using the steps below, before you rely on it.

For local work, copy the commented `BACKUP_*` block from `apps/cms/.dev.vars.example`. Point it at a throwaway bucket (MinIO, or a B2 test bucket), never at production's.

## Cost

Approximate, at current public prices (check each provider's pricing page; these move):

- **Backblaze B2**: about US$6 to 7 per TB per month for storage, the first 10 GB free, uploads free, downloads free up to three times what you store. Retained data is roughly 23 database exports (7 + 4 + 12, some overlapping) plus one encrypted copy of the files. A job board with a few hundred MB of CVs and logos and a database of tens of MB stays inside the free 10 GB: **US$0 a month**; at 100 GB it is about US$0.60.
- **Cloudflare R2 reads** for the file sync: a daily list (one Class A operation per 1,000 files) and a read per new or changed file, all inside R2's monthly free allowance. R2 does not charge egress.
- **Workers**: runs inside the existing hourly cron. No new binding, queue, cron or plan. CPU and request use is a few seconds a day for a small site.
- A restore downloads everything once: free on B2 up to the three-times allowance.

## The admin page

`/admin/backups` (super admins only; everyone else gets 401 or 403 from the page's endpoints). It shows the destination, the schedule, the retention, the last 30 runs (status, how it started, times, documents and encrypted bytes, files copied of checked, failures), a warning after 36 hours without a good run, **Back up now** (starts a run, or carries on the running one, for 15 seconds; the cron finishes bigger ones), and **Download** on a finished run: 15-minute links to its manifest and encrypted parts (useless without the key).

## Restore

Into an **empty** database and (optionally) an empty bucket. Never restore over a database that has data: the script refuses.

1. Create the new Postgres (Neon or local). Do **not** point this at production unless you are replacing it on purpose.
2. Migrate it to the schema of the code the backup came from (the same commit, or any later one that still has every collection):

   ```bash
   cd apps/cms
   DATABASE_URL=postgres://… PAYLOAD_SECRET=… pnpm payload migrate
   ```
3. Restore, with the same `BACKUP_*` values the backups were made with:

   ```bash
   RESTORE_CONFIRM=1 DATABASE_URL=postgres://… PAYLOAD_SECRET=… \
   BACKUP_S3_ENDPOINT=… BACKUP_S3_BUCKET=… BACKUP_S3_ACCESS_KEY_ID=… BACKUP_S3_SECRET_ACCESS_KEY=… \
   BACKUP_S3_REGION=… BACKUP_ENCRYPTION_KEY=… \
   pnpm --filter cms restore:backup
   ```

   - It restores the newest run; `RESTORE_RUN_ID=<runId>` picks another (the folder name under `db/`).
   - To restore files too, add an empty R2 bucket and an R2 S3 API token (*R2 → Manage API tokens*, Object Read & Write): `RESTORE_FILES_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com RESTORE_FILES_BUCKET=… RESTORE_FILES_ACCESS_KEY_ID=… RESTORE_FILES_SECRET_ACCESS_KEY=…`.
   - Documents keep their original ids; relationships and globals are restored; password hashes come across, so existing sign-ins work. The id counters are moved past the restored ids.
   - On any error the database is partly filled: drop it, recreate it empty and run again.
4. Point the Worker at the new database (Hyperdrive origin, or `DATABASE_URL` on a preview) and the new bucket (`MEDIA` binding), and check a sign-in, a job and a CV.

The restore is exercised by `packages/payload-backups/src/backup.integration.test.ts` against fixtures (users, organisations, posts, a global; a user/organisation cycle, a required relationship, a polymorphic hasMany, an array of relationships, two locales): it backs up, restores into a second empty database and an empty bucket, signs in with the restored password, and compares everything.

## Settings

Required together: `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_ENCRYPTION_KEY`. Optional: `BACKUP_S3_REGION` (default `us-east-1`), `BACKUP_S3_PREFIX` (default `mission-control/`), `BACKUP_ALERT_EMAIL`, `BACKUP_HOUR_UTC` (default 14). All are read per request, never at module scope. Code options (`payloadBackups({...})`): `retention`, `exclude`, `partBytes`, `pageSize`, `tickBudgetMs`, `maxFileBytes`, `access`, `alertRecipients`, `bucket`.

## Speeding it up (optional, needs a wrangler change)

The hourly cron is the only driver, so a very large database or bucket takes one tick of work per hour. Adding a cron such as `*/10 * * * *` to `triggers.crons` and the `hourly` queue's schedule would finish a big first run sooner. It is not needed for a small site, and it is a wrangler edit, so it was left out.

## Layout of the destination

```
mission-control/
  db/<runId>/manifest.json            plain JSON: counts, part names, key fingerprint
  db/<runId>/<collection>/000001.ndjson.gz.enc
  db/<runId>/globals.ndjson.gz.enc
  files/<r2 key>                      encrypted copy; x-amz-meta-ct = original content type
```

`<runId>` is `YYYYMMDDTHHMMSSZ-xxxxxx` (UTC start time), so folders sort by date.
