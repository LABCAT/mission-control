import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "saved_jobs" ADD COLUMN "legacy_ref" varchar;
  CREATE INDEX "saved_jobs_legacy_ref_idx" ON "saved_jobs" USING btree ("legacy_ref");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX "saved_jobs_legacy_ref_idx";
  ALTER TABLE "saved_jobs" DROP COLUMN "legacy_ref";`)
}
