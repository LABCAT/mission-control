# Import verification report (PJ-68)

Compares what the legacy WordPress database holds with what the import put into Payload, per entity.
Code: `packages/payload-wp-import/src/verify/`. Tests: `verify.test.ts`, against the made-up fixtures only.

## How to run it

Run it after the importers (PJ-61 to PJ-67), against a **dev** database, never production. It is read-only on both
sides: the legacy session is `READ ONLY`, and Payload is only read (the importers run as a dry run).

```bash
export WP_IMPORT_MYSQL_URL='mysql://READONLY_USER:…@HOST:3306/DB'   # a copy of the legacy database, read-only user
# DATABASE_URL / PAYLOAD_SECRET as for any CMS script, pointing at Neon dev or the local database
pnpm wp-verify --tenant vwok --expect alerts=248 --expect saved-job-users=240
# or part of it: pnpm wp-verify --tenant vwok --only alerts,saved-jobs
```

Files are written to `wp-verify-report/` (`--out <dir>` to change): `summary.md`, one `<entity>.md` per importer, and
`legacy-meta-keys.md`. The reports hold counts, skip reasons and legacy ids only. Importer error messages are left
out (they can quote a legacy value): a failed row is listed by legacy id, and the message is in
`pnpm wp-import <entity> --dry-run`. No names, emails or meta values. Keep them out of git unless that has been checked.

Exit code `0`: every entity matches (warnings are allowed). `1`: something does not match. `2`: bad usage, unknown
tenant, or the run could not start.

## What the columns mean

| Column | Meaning |
|---|---|
| Legacy | Rows the importer read from the legacy database (created + updated + skipped + failed in the dry run). |
| Skipped | Rows the importer deliberately leaves out, with the reasons in the entity report. |
| Failed | Rows it could not map. |
| To create | Rows a real run would still create, i.e. not in the new database yet. |
| New | Documents of the tenant that carry a legacy key (`legacyId`, or `legacyRef` for the ledgers, `tenants.tenant` for users). |
| Legacy − new | The difference the pass rule looks at. |

An entity **fails** when its read aborted, any row failed, any row is still to be created, or `|legacy − new|` is
more than the skipped total (the PJ-68 rule). "Still to create" and "failed" are stricter than the task text: a
missing row is a loss even when many other rows were skipped. A **warning** (exit `0`) is a document in the new
database with a legacy key that this read did not match, for example a job taken off the legacy site since. The
`locations` importer is an audit: it reports resolved and unresolved labels and has no count to compare.

## Checks specific to alerts and saved jobs (PJ-66)

- `--expect alerts=N` compares N with the number of users whose `jr_alert_status` is `active`.
- `--expect saved-job-users=N` compares N with the number of users that have a `_starred_jobs` row.
- `legacy-meta-keys.md` lists, for every user meta key the alert importer reads, how many users have it, plus any
  other `jr_alert*` key in the legacy database. A missing filter key is a warning that names the candidates; a
  missing `jr_alert_status` or `_starred_jobs` is a failure.

## Not verified

Written without access to the legacy database or Neon. Only fixtures were run, so none of this is confirmed:

- **The filter meta key names guessed in PJ-66**: `jr_alert_keywords`, `jr_alert_job_cat`, `jr_alert_job_type`,
  `jr_alert_locations` (`LEGACY_ALERT_META`). Even the status key `jr_alert_status` and `_starred_jobs` come from the
  audit and the PJ-66 notes, not from a live row. The meta check in this report is how to confirm them. If a name is
  wrong, fix `LEGACY_ALERT_META` (or pass `alertMeta`), re-run `pnpm wp-import alerts`, then verify again.
- **The expected legacy figures, 248 alerts and 240 users with saved jobs** (PJ-66 notes), have not been seen on a
  real database. `--expect` states them but does not assume them. It is not known whether 248 means active
  subscribers (what `--expect alerts` reads) or alerts after the same-address merge.
- **The shape of the legacy tables**: the reader assumes the `wp_` prefix and the standard `usermeta` columns; it
  was tested on fixtures that have them.
- **Performance and size**: the new side is counted by loading each collection's matching documents with the local
  API (`pagination: false`, depth 0). Fine for the tenant's volumes expected here; unchecked on a full import.
- **Real Payload counts**: the unit tests use the in-memory stand-in of the local API; the local run above covered the real
  `exists` and `tenants.tenant` queries on Postgres 16.
- **The `pnpm wp-verify` entry script was run once, locally, on throwaway databases**: the CMS migrated into a local
  Postgres 16 and the repo's made-up fixture tables loaded into a local MariaDB 10.11, read through a `SELECT`-only user,
  after `pnpm wp-import all` had imported them. It read without changing any row count, and exited 1 on the failures
  the fixtures contain. It has not been run on Postgres 18, Neon or a real legacy copy, so volumes and the real
  meta keys are still untested. Importers that share a collection (`organisations`, `job-organisations`) are judged together.
- **Applications are not imported or counted** (decision 1), so there is no applications row.
