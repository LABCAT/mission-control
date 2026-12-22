import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "jobs_locales" ADD COLUMN "description_text" varchar;`)

  // Backfill from the Lexical description, in batches of one statement: additive, idempotent
  // (only rows still without text) and read-only on every other column. The rule matches
  // `descriptionToSearchText` in packages/payload-jobs/src/job-search-text.ts: per `children`
  // array, join its direct text nodes with nothing; join the arrays in document order with one
  // space; collapse whitespace. `silent` turns the structural errors strict mode would raise on
  // non-object values into "no match".
  await db.execute(sql`
   UPDATE "jobs_locales" AS jl
   SET "description_text" = COALESCE((
     SELECT btrim(regexp_replace(string_agg(arr.line, ' ' ORDER BY arr.n), '\\s+', ' ', 'g'))
     FROM (
       SELECT p.n, (
         SELECT string_agg(e.value ->> 'text', '' ORDER BY e.i)
         FROM jsonb_array_elements(p.c) WITH ORDINALITY AS e(value, i)
         WHERE jsonb_typeof(e.value -> 'text') = 'string'
       ) AS line
       FROM jsonb_path_query(jl."description", 'strict $.root.**.children', '{}'::jsonb, true) WITH ORDINALITY AS p(c, n)
       WHERE jsonb_typeof(p.c) = 'array'
     ) AS arr
     WHERE arr.line IS NOT NULL AND arr.line <> ''
   ), '')
   WHERE jl."description" IS NOT NULL
     AND jsonb_typeof(jl."description") = 'object'
     AND jl."description_text" IS NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "jobs_locales" DROP COLUMN "description_text";`)
}
