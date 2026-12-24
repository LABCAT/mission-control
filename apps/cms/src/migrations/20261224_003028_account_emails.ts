import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'account-verify-email' BEFORE 'alert-confirm';
  ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'account-password-reset' BEFORE 'alert-confirm';
  ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'account-welcome' BEFORE 'alert-confirm';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "email_templates" ALTER COLUMN "event" SET DATA TYPE text;
  DROP TYPE "public"."enum_email_templates_event";
  CREATE TYPE "public"."enum_email_templates_event" AS ENUM('job-submitted', 'job-submitted-admin', 'job-edited-pending', 'job-approved', 'job-expired', 'order-created', 'order-created-admin', 'order-paid', 'order-cancelled', 'organisation-page-requested', 'organisation-page-approved', 'application-received', 'application-copy', 'application-admin-copy', 'organisation-invite', 'organisation-join-request', 'organisation-possible-duplicate', 'alert-confirm', 'alert-digest', 'alert-manage-link');
  ALTER TABLE "email_templates" ALTER COLUMN "event" SET DATA TYPE "public"."enum_email_templates_event" USING "event"::"public"."enum_email_templates_event";`)
}
