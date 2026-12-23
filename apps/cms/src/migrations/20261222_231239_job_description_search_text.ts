import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "jobs_locales" ADD COLUMN "description_text" varchar;`)

  // Backfill from the Lexical description: additive, idempotent (only rows still without text)
  // and read-only on every other column. The rule matches `descriptionToSearchText` in
  // packages/payload-jobs/src/job-search-text.ts: walk the nodes from the root down `children`
  // in document order (parents before children, siblings by position); a node with a text string
  // adds that text, a link/autolink/mark adds nothing, any other node adds a space; then collapse
  // whitespace and trim. The walk keeps each node's position path so the order is explicit.
  await db.execute(sql`
   UPDATE "jobs_locales" AS jl
   SET "description_text" = COALESCE((
     WITH RECURSIVE walk(node, path) AS (
       SELECT jl."description" -> 'root', ARRAY[]::integer[]
       WHERE jsonb_typeof(jl."description" -> 'root') = 'object'
       UNION ALL
       SELECT c.value, w.path || c.i::integer
       FROM walk w
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(w.node -> 'children') = 'array' THEN w.node -> 'children' ELSE '[]'::jsonb END
       ) WITH ORDINALITY AS c(value, i)
       WHERE jsonb_typeof(c.value) = 'object'
     )
     SELECT btrim(regexp_replace(string_agg(
       CASE
         WHEN jsonb_typeof(walk.node -> 'text') = 'string' THEN walk.node ->> 'text'
         WHEN (walk.node ->> 'type') IN ('autolink', 'link', 'mark') THEN ''
         ELSE ' '
       END, '' ORDER BY walk.path), '\\s+', ' ', 'g'))
     FROM walk
   ), '')
   WHERE jl."description" IS NOT NULL
     AND jsonb_typeof(jl."description") = 'object'
     AND jl."description_text" IS NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "jobs_locales" DROP COLUMN "description_text";`)
}
