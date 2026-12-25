import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "tenants" ADD COLUMN "job_listing_types_listed_separately" boolean DEFAULT true;
  ALTER TABLE "tenants" ADD COLUMN "alerts_digest_max_jobs" numeric DEFAULT 20;
  ALTER TABLE "tenants" ADD COLUMN "alerts_digest_hour" numeric DEFAULT 9;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "tenants" DROP COLUMN "job_listing_types_listed_separately";
  ALTER TABLE "tenants" DROP COLUMN "alerts_digest_max_jobs";
  ALTER TABLE "tenants" DROP COLUMN "alerts_digest_hour";`)
}
