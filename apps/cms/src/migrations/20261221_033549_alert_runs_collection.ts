import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

type Executor = { execute: (query: ReturnType<typeof sql>) => Promise<unknown> }

/**
 * Migration creating the alert-runs collection (PJ-48).
 * One record per run per tenant, tracking daily/weekly digest execution.
 * No PII is stored; per-email detail comes from the email log.
 */

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_alert_run_frequency" AS ENUM('daily', 'weekly');
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'run-alert-digest' AFTER 'purge-unconfirmed-alerts';
  ALTER TYPE "public"."enum_payload_jobs_log_parent_task_slug" ADD VALUE 'run-alert-digest' AFTER 'purge-unconfirmed-alerts';
  CREATE TABLE "alert_runs" (
   "id" serial NOT NULL PRIMARY KEY,
   "started_at" timestamp with time zone NOT NULL DEFAULT now(),
   "finished_at" timestamp with time zone,
   "alerts_checked" integer NOT NULL DEFAULT 0,
   "emails_sent" integer NOT NULL DEFAULT 0,
   "emails_failed" integer NOT NULL DEFAULT 0,
   "tenant_id" integer NOT NULL REFERENCES "tenants" ("id") ON DELETE CASCADE,
   "frequency" "enum_alert_run_frequency" NOT NULL DEFAULT 'daily',
   "schedule_cron" varchar NOT NULL DEFAULT '0 9 * * *',
   UNIQUE ("tenant_id", "frequency", "schedule_cron")
  )`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE IF EXISTS "alert_runs" CASCADE`)
  await db.execute(sql`
   ALTER TYPE "public"."enum_payload_jobs_log_parent_task_slug" DROP VALUE 'run-alert-digest'`)
  await db.execute(sql`
   ALTER TYPE "public"."enum_payload_jobs_log_task_slug" DROP VALUE 'run-alert-digest'`)
  await db.execute(sql`
   DROP TYPE IF EXISTS "public"."enum_alert_run_frequency"`)
}