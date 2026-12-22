import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'alert-digest' BEFORE 'alert-manage-link';
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE IF NOT EXISTS 'run-alert-digest' BEFORE 'xero-invoice-sync';
  ALTER TYPE "public"."enum_payload_jobs_log_parent_task_slug" ADD VALUE IF NOT EXISTS 'run-alert-digest' BEFORE 'xero-invoice-sync';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE IF NOT EXISTS 'run-alert-digest' BEFORE 'xero-invoice-sync';
  CREATE TABLE "alert_runs" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"tenant_id" integer,
  	"started_at" timestamp(3) with time zone NOT NULL,
  	"finished_at" timestamp(3) with time zone,
  	"alerts_checked" numeric DEFAULT 0,
  	"emails_sent" numeric DEFAULT 0,
  	"emails_failed" numeric DEFAULT 0,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "alert_runs_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "alert_runs_id" integer;
  ALTER TABLE "alert_runs" ADD CONSTRAINT "alert_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "alert_runs_rels" ADD CONSTRAINT "alert_runs_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."alert_runs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "alert_runs_rels" ADD CONSTRAINT "alert_runs_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "alert_runs_tenant_idx" ON "alert_runs" USING btree ("tenant_id");
  CREATE INDEX "alert_runs_started_at_idx" ON "alert_runs" USING btree ("started_at");
  CREATE INDEX "alert_runs_updated_at_idx" ON "alert_runs" USING btree ("updated_at");
  CREATE INDEX "alert_runs_created_at_idx" ON "alert_runs" USING btree ("created_at");
  CREATE INDEX "alert_runs_rels_order_idx" ON "alert_runs_rels" USING btree ("order");
  CREATE INDEX "alert_runs_rels_parent_idx" ON "alert_runs_rels" USING btree ("parent_id");
  CREATE INDEX "alert_runs_rels_path_idx" ON "alert_runs_rels" USING btree ("path");
  CREATE INDEX "alert_runs_rels_users_id_idx" ON "alert_runs_rels" USING btree ("users_id");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_alert_runs_fk" FOREIGN KEY ("alert_runs_id") REFERENCES "public"."alert_runs"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_alert_runs_id_idx" ON "payload_locked_documents_rels" USING btree ("alert_runs_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // The enum values added in up() ('alert-digest', 'run-alert-digest') are left in place:
  // Postgres cannot drop an enum value, and recreating the types would fail, or lose rows,
  // if any email template or job log already uses them. up() adds them with IF NOT EXISTS.
  await db.execute(sql`
   DROP INDEX "payload_locked_documents_rels_alert_runs_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_alert_runs_fk";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "alert_runs_id";
  DROP TABLE "alert_runs_rels" CASCADE;
  DROP TABLE "alert_runs" CASCADE;`)
}
