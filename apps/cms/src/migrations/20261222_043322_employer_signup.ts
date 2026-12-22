import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_tenants_employer_signup_default_kind" AS ENUM('employer', 'agency');
  CREATE TYPE "public"."enum_tenants_employer_signup_duplicate_handling" AS ENUM('flag-and-ask', 'flag', 'off');
  ALTER TYPE "public"."enum_organisations_type" ADD VALUE IF NOT EXISTS 'employer' BEFORE 'business';
  ALTER TYPE "public"."enum_organisations_type" ADD VALUE IF NOT EXISTS 'agency' BEFORE 'business';
  ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'organisation-invite' BEFORE 'alert-confirm';
  ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'organisation-join-request' BEFORE 'alert-confirm';
  ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'organisation-possible-duplicate' BEFORE 'alert-confirm';
  ALTER TABLE "users" ADD COLUMN "use_credits" boolean DEFAULT true;
  ALTER TABLE "users" ADD COLUMN "can_buy" boolean DEFAULT false;
  ALTER TABLE "tenants" ADD COLUMN "employer_signup_default_kind" "enum_tenants_employer_signup_default_kind" DEFAULT 'employer';
  ALTER TABLE "tenants" ADD COLUMN "employer_signup_duplicate_handling" "enum_tenants_employer_signup_duplicate_handling" DEFAULT 'flag-and-ask';
  ALTER TABLE "tenants" ADD COLUMN "employer_signup_allow_members" boolean DEFAULT true;
  ALTER TABLE "tenants" ADD COLUMN "employer_signup_invite_days" numeric DEFAULT 7;
  ALTER TABLE "tenants" ADD COLUMN "employer_signup_join_request_days" numeric DEFAULT 14;
  ALTER TABLE "tenants" ADD COLUMN "employer_signup_block_disposable_emails" boolean DEFAULT true;
  ALTER TABLE "tenants" ADD COLUMN "employer_signup_extra_disposable_domains" varchar;
  ALTER TABLE "organisations" ADD COLUMN "merged_into_id" integer;
  ALTER TABLE "organisations" ADD CONSTRAINT "organisations_merged_into_id_organisations_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."organisations"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "organisations_merged_into_idx" ON "organisations" USING btree ("merged_into_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // The enum values added in up() ('employer' and 'agency' on organisations.type, and the
  // three organisation-* email events) are left in place: Postgres cannot drop an enum value,
  // and recreating the types would fail, or lose rows, once an organisation or email template
  // uses them. up() adds them with IF NOT EXISTS, so re-applying works.
  await db.execute(sql`
   DROP INDEX "organisations_merged_into_idx";
  ALTER TABLE "organisations" DROP CONSTRAINT "organisations_merged_into_id_organisations_id_fk";
  ALTER TABLE "organisations" DROP COLUMN "merged_into_id";
  ALTER TABLE "users" DROP COLUMN "use_credits";
  ALTER TABLE "users" DROP COLUMN "can_buy";
  ALTER TABLE "tenants" DROP COLUMN "employer_signup_default_kind";
  ALTER TABLE "tenants" DROP COLUMN "employer_signup_duplicate_handling";
  ALTER TABLE "tenants" DROP COLUMN "employer_signup_allow_members";
  ALTER TABLE "tenants" DROP COLUMN "employer_signup_invite_days";
  ALTER TABLE "tenants" DROP COLUMN "employer_signup_join_request_days";
  ALTER TABLE "tenants" DROP COLUMN "employer_signup_block_disposable_emails";
  ALTER TABLE "tenants" DROP COLUMN "employer_signup_extra_disposable_domains";
  DROP TYPE "public"."enum_tenants_employer_signup_default_kind";
  DROP TYPE "public"."enum_tenants_employer_signup_duplicate_handling";`)
}
