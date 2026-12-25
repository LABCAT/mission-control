# AGENTS.md – mission-control

Read this before doing anything. Task prompts come from the Daruma board (project **Payload Jobs**, `PJ-*`); the full plan is in `docs/migration/`.

## Setup (macOS / Linux)

```bash
fnm use                      # Node from .node-version (24.22.x). Wrong Node = engine warnings + odd failures
pnpm install
docker compose up -d         # Postgres on localhost:8900 (orbit/orbit/orbit)
docker compose exec postgres createdb -U orbit orbit_test # once, for isolated integration tests
cp apps/cms/.dev.vars.example apps/cms/.dev.vars   # then set PAYLOAD_SECRET to a random string
cd apps/cms && DATABASE_URL=postgres://orbit:orbit@localhost:8900/orbit PAYLOAD_SECRET=dev pnpm payload migrate
pnpm dev                     # from repo root; admin at the printed localhost URL + /admin
```

## Checks (all must pass before a PR)

```bash
pnpm typecheck && pnpm lint && TEST_DATABASE_URL=postgres://orbit:orbit@localhost:8900/orbit_test pnpm test && pnpm --filter cms build
```

Tests that push Payload schema require `TEST_DATABASE_URL` to point to a disposable database; do not use the CMS development database.

Each `bootTestPayload` call pushes into its own throwaway schema (`mc_test_*`) and drops it on teardown, so one test database serves the whole suite and drizzle never offers one test's tables as a rename of another's.

CI is `.github/workflows/mc-checks.yml`. Don't edit orbit's `ci.yml` or `release.yml`.

PR runs are scoped by `.github/scripts/ci-scope.mjs` (PJ-146): a PR that changes only Markdown skips the heavy jobs (they report *skipped*), and Lighthouse runs only when the change can reach the public site. Pushes to `main` and anything unclear run everything. If you add a path that affects the site build, check the lists in that script.

The `Migration round-trip` job runs `.github/scripts/migration-round-trip.sh`, which migrates a disposable Postgres up, rolls every batch back down, and migrates up again, then compares the schema. Run it locally against the dev database with:

```bash
DATABASE_URL=postgres://orbit:orbit@localhost:8900/orbit PAYLOAD_SECRET=dev .github/scripts/migration-round-trip.sh
```

## Definition of done

`docs/features/catalogue.yaml` is the acceptance criteria. Every feature PR:

- adds or updates the stories it changes (id, area, role, story, steps, expected, settings, `mvp`, `status`, `tests`);
- tags its tests with the story id in the test title, e.g. `it('publishes a paid job @S-041')` — Playwright e2e for user journeys, unit/integration for details;
- runs `pnpm features:report` (CI runs `scripts/features/report.mjs`) and leaves no MVP story marked `built` without a test. CI fails when one has none.

## Schema changes and migrations

Dev schema push is **off** (drizzle-kit can't run in workerd), so every collection, field or global change needs a migration.

1. Change the config, then regenerate the types:
   ```bash
   cd apps/cms
   DATABASE_URL=… PAYLOAD_SECRET=dev pnpm generate:types
   ```
2. With the local DB migrated to the latest version, create the migration:
   ```bash
   pnpm payload migrate:create <short_name>
   ```
   Then apply it with `pnpm payload migrate`, and check that `pnpm payload migrate:down` reverts it cleanly.
3. Commit the migration on its **own commit**, and add the `migration` label to the PR.
4. If you need to redo a migration, migrate it down first. Then delete its `.ts`/`.json` files, remove it from `migrations/index.ts`, and create it again. Never edit a migration that's already on `main`.
5. Never run migrations against Neon. Releases do that.

### Migration last (binding for reviewers too)

Schema PRs are built and reviewed **without** a migration:

- The PR changes the config and types only, and carries the `needs-migration` label. A missing migration on a `needs-migration` PR is expected. It is **not** a finding, so reviewers must not raise it.
- When the PR is next to merge, the orchestrator has the migration generated on top of the latest `main` (steps 2–4 above). The migration goes on its own commit, gets an up/down/up check, and the label changes to `migration`.
- A PR labelled `migration`, or one with no migration label that changes the schema, must include its migration. That is a valid finding.

This keeps migrations in merge order and avoids conflicting migration files across parallel PRs.

## Payload 4 beta gotchas (learned the hard way)

- **Globals and collections get versions by default.** Set `versions: false` unless you need history. Otherwise you get extra `_v` tables.
- **The jobs local API checks access.** System code (cron, hooks) must pass `overrideAccess: true` to `payload.jobs.run`. Cron calls have no user.
- **Scheduled tasks:** `schedule[].cron` uses 6 fields (seconds first). `handleSchedules` queues the job for the *next* matching time, and a later tick runs it.
- **Password hashing:** Workers rejects PBKDF2 above 100k iterations. Keep `auth.passwordHashIterations: 100000`.
- **Hyperdrive:** read it through the getter in `payload.config.ts`, and never at module scope. Keep `maxUses: 1`.
- **Workspace packages are TS source** (`exports: ./src/index.ts`). This works for both the Vite build and the `payload` CLI, with no build step.
- **`migrate:reset` is broken.** In 4.0.0-beta.7 it walks the applied migrations oldest-first, so the first `down()` runs against a schema its `up()` has already had removed (an early "relation does not exist"). Roll back batch by batch with `migrate:down` instead.
- **Types:** after changing the config, regenerate `payload-types.ts` before typechecking.

## Testing a Worker cron locally

With `pnpm dev` running:
```bash
curl "http://localhost:<port>/cdn-cgi/handler/scheduled?cron=0+*+*+*+*"
```
Errors show up in `POST /cdn-cgi/local/explorer/api/local/observability/query` with `{"sql":"SELECT * FROM logs ORDER BY rowid DESC LIMIT 10"}`.

## Git and PRs

- **`gh` defaults to this repo**, but the clone has two remotes. Pass `--repo LABCAT/mission-control` if `gh` complains.
- **Never push to `upstream`** (orbit). See `docs/UPSTREAM.md`.
- **One task per branch and per PR, based on `main`.** Don't stack PRs on other unmerged branches: a stacked PR gets merged into the wrong base.
- **A merge to `main` deploys to production and runs migrations.** PRs labelled `migration` are always merged by the founder.
- **PR body:** the task slug, what changed, how you checked it, and any migration.

## Boundaries

- **Job-board code** goes in `packages/*` and new `apps/*`. Edit orbit's files in `apps/cms` only as much as you have to, and mark the edits with `// mission-control:`.
- **UI:** Rocketship first (`@labcat2020/rocketship`). A missing generic component belongs in `LABCAT/rocketship`: flag it in the PR and don't build it here.
- **Pinned versions:** match orbit's Payload beta exactly.
- **No secrets** in code, docs or logs.
- **Escalate instead of guessing:** spending money, production secrets, DNS, running migrations on Neon, and anything to do with deleting data.
