import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_email_templates_event" ADD VALUE 'job-expiring-soon' BEFORE 'order-created';
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'expire-jobs' BEFORE 'purge-unconfirmed-alerts';
  ALTER TYPE "public"."enum_payload_jobs_log_parent_task_slug" ADD VALUE 'expire-jobs' BEFORE 'purge-unconfirmed-alerts';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'expire-jobs' BEFORE 'purge-unconfirmed-alerts';
  ALTER TABLE "tenants" ADD COLUMN "job_expiry_reminder_days" varchar DEFAULT '5, 1';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "email_templates" ALTER COLUMN "event" SET DATA TYPE text;
  DROP TYPE "public"."enum_email_templates_event";
  CREATE TYPE "public"."enum_email_templates_event" AS ENUM('job-submitted', 'job-submitted-admin', 'job-edited-pending', 'job-approved', 'job-rejected', 'job-expired', 'order-created', 'order-created-admin', 'order-paid', 'order-cancelled', 'organisation-page-requested', 'organisation-page-approved', 'application-received', 'application-copy', 'application-admin-copy', 'organisation-invite', 'organisation-join-request', 'organisation-possible-duplicate', 'account-verify-email', 'account-password-reset', 'account-sign-in-code', 'account-welcome', 'alert-confirm', 'alert-digest', 'alert-manage-link');
  ALTER TABLE "email_templates" ALTER COLUMN "event" SET DATA TYPE "public"."enum_email_templates_event" USING "event"::"public"."enum_email_templates_event";
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'heartbeat', 'expire-job-placements', 'purge-form-submissions', 'delete-expired-applications', 'email-log-retention', 'purge-unconfirmed-alerts', 'run-alert-digest', 'xero-invoice-sync');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "parent_task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_parent_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_parent_task_slug" AS ENUM('inline', 'heartbeat', 'expire-job-placements', 'purge-form-submissions', 'delete-expired-applications', 'email-log-retention', 'purge-unconfirmed-alerts', 'run-alert-digest', 'xero-invoice-sync');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "parent_task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_parent_task_slug" USING "parent_task_slug"::"public"."enum_payload_jobs_log_parent_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'heartbeat', 'expire-job-placements', 'purge-form-submissions', 'delete-expired-applications', 'email-log-retention', 'purge-unconfirmed-alerts', 'run-alert-digest', 'xero-invoice-sync');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  ALTER TABLE "tenants" DROP COLUMN "job_expiry_reminder_days";`)
}
