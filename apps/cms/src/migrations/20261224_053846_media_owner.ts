import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "media" ADD COLUMN "organisation_id" integer;
  ALTER TABLE "_media_v" ADD COLUMN "version_organisation_id" integer;
  ALTER TABLE "media" ADD CONSTRAINT "media_organisation_id_organisations_id_fk" FOREIGN KEY ("organisation_id") REFERENCES "public"."organisations"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_media_v" ADD CONSTRAINT "_media_v_version_organisation_id_organisations_id_fk" FOREIGN KEY ("version_organisation_id") REFERENCES "public"."organisations"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "media_organisation_idx" ON "media" USING btree ("organisation_id");
  CREATE INDEX "_media_v_version_version_organisation_idx" ON "_media_v" USING btree ("version_organisation_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "media" DROP CONSTRAINT "media_organisation_id_organisations_id_fk";
  
  ALTER TABLE "_media_v" DROP CONSTRAINT "_media_v_version_organisation_id_organisations_id_fk";
  
  DROP INDEX "media_organisation_idx";
  DROP INDEX "_media_v_version_version_organisation_idx";
  ALTER TABLE "media" DROP COLUMN "organisation_id";
  ALTER TABLE "_media_v" DROP COLUMN "version_organisation_id";`)
}
