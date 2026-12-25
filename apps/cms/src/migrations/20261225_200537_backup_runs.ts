import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_backup_runs_status" AS ENUM('running', 'succeeded', 'partial', 'failed');
  CREATE TYPE "public"."enum_backup_runs_trigger" AS ENUM('schedule', 'manual');
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'backup-tick' BEFORE 'xero-invoice-sync';
  ALTER TYPE "public"."enum_payload_jobs_log_parent_task_slug" ADD VALUE 'backup-tick' BEFORE 'xero-invoice-sync';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'backup-tick' BEFORE 'xero-invoice-sync';
  CREATE TABLE "backup_runs" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"run_id" varchar NOT NULL,
  	"status" "enum_backup_runs_status" DEFAULT 'running' NOT NULL,
  	"trigger" "enum_backup_runs_trigger" DEFAULT 'schedule' NOT NULL,
  	"phase" varchar,
  	"started_at" timestamp(3) with time zone NOT NULL,
  	"finished_at" timestamp(3) with time zone,
  	"last_step_at" timestamp(3) with time zone,
  	"error" varchar,
  	"db_docs" numeric DEFAULT 0,
  	"db_bytes" numeric DEFAULT 0,
  	"files_checked" numeric DEFAULT 0,
  	"files_copied" numeric DEFAULT 0,
  	"files_bytes" numeric DEFAULT 0,
  	"files_failed" numeric DEFAULT 0,
  	"alerted_at" timestamp(3) with time zone,
  	"purged_at" timestamp(3) with time zone,
  	"state" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "backup_runs_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "backup_runs_id" integer;
  ALTER TABLE "backup_runs_rels" ADD CONSTRAINT "backup_runs_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."backup_runs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "backup_runs_rels" ADD CONSTRAINT "backup_runs_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE UNIQUE INDEX "backup_runs_run_id_idx" ON "backup_runs" USING btree ("run_id");
  CREATE INDEX "backup_runs_status_idx" ON "backup_runs" USING btree ("status");
  CREATE INDEX "backup_runs_started_at_idx" ON "backup_runs" USING btree ("started_at");
  CREATE INDEX "backup_runs_updated_at_idx" ON "backup_runs" USING btree ("updated_at");
  CREATE INDEX "backup_runs_created_at_idx" ON "backup_runs" USING btree ("created_at");
  CREATE INDEX "backup_runs_rels_order_idx" ON "backup_runs_rels" USING btree ("order");
  CREATE INDEX "backup_runs_rels_parent_idx" ON "backup_runs_rels" USING btree ("parent_id");
  CREATE INDEX "backup_runs_rels_path_idx" ON "backup_runs_rels" USING btree ("path");
  CREATE INDEX "backup_runs_rels_users_id_idx" ON "backup_runs_rels" USING btree ("users_id");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_backup_runs_fk" FOREIGN KEY ("backup_runs_id") REFERENCES "public"."backup_runs"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_backup_runs_id_idx" ON "payload_locked_documents_rels" USING btree ("backup_runs_id");`)
}

// mission-control: `DROP TABLE ... CASCADE` already removes the locked-documents foreign key, so
// the generated DROP CONSTRAINT is IF EXISTS; and queue rows of the backup task are removed so the
// enums can shrink back (they are only the task's own transient jobs and log lines).
export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "backup_runs" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "backup_runs_rels" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "backup_runs" CASCADE;
  DROP TABLE "backup_runs_rels" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_backup_runs_fk";
  
  DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'backup-tick' OR "parent_task_slug" = 'backup-tick';
  DELETE FROM "payload_jobs" WHERE "task_slug" = 'backup-tick';
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'heartbeat', 'expire-job-placements', 'purge-form-submissions', 'delete-expired-applications', 'email-log-retention', 'expire-jobs', 'purge-unconfirmed-alerts', 'run-alert-digest', 'xero-invoice-sync');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "parent_task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_parent_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_parent_task_slug" AS ENUM('inline', 'heartbeat', 'expire-job-placements', 'purge-form-submissions', 'delete-expired-applications', 'email-log-retention', 'expire-jobs', 'purge-unconfirmed-alerts', 'run-alert-digest', 'xero-invoice-sync');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "parent_task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_parent_task_slug" USING "parent_task_slug"::"public"."enum_payload_jobs_log_parent_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'heartbeat', 'expire-job-placements', 'purge-form-submissions', 'delete-expired-applications', 'email-log-retention', 'expire-jobs', 'purge-unconfirmed-alerts', 'run-alert-digest', 'xero-invoice-sync');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  DROP INDEX "payload_locked_documents_rels_backup_runs_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "backup_runs_id";
  DROP TYPE "public"."enum_backup_runs_status";
  DROP TYPE "public"."enum_backup_runs_trigger";`)
}
