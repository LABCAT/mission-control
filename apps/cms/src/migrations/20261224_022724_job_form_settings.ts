import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "tenants" ADD COLUMN "job_form_require_category" boolean DEFAULT true;
  ALTER TABLE "tenants" ADD COLUMN "job_form_category_editable" boolean DEFAULT true;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "tenants" DROP COLUMN "job_form_require_category";
  ALTER TABLE "tenants" DROP COLUMN "job_form_category_editable";`)
}
