import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "saved_jobs" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"user_id" integer NOT NULL,
  	"job_id" integer NOT NULL,
  	"tenant_id" integer,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "saved_jobs_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "saved_jobs_id" integer;
  ALTER TABLE "saved_jobs" ADD CONSTRAINT "saved_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "saved_jobs" ADD CONSTRAINT "saved_jobs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "saved_jobs" ADD CONSTRAINT "saved_jobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "saved_jobs_rels" ADD CONSTRAINT "saved_jobs_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."saved_jobs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "saved_jobs_rels" ADD CONSTRAINT "saved_jobs_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "saved_jobs_user_idx" ON "saved_jobs" USING btree ("user_id");
  CREATE INDEX "saved_jobs_job_idx" ON "saved_jobs" USING btree ("job_id");
  CREATE INDEX "saved_jobs_tenant_idx" ON "saved_jobs" USING btree ("tenant_id");
  CREATE INDEX "saved_jobs_updated_at_idx" ON "saved_jobs" USING btree ("updated_at");
  CREATE INDEX "saved_jobs_created_at_idx" ON "saved_jobs" USING btree ("created_at");
  CREATE UNIQUE INDEX "user_job_idx" ON "saved_jobs" USING btree ("user_id","job_id");
  CREATE INDEX "saved_jobs_rels_order_idx" ON "saved_jobs_rels" USING btree ("order");
  CREATE INDEX "saved_jobs_rels_parent_idx" ON "saved_jobs_rels" USING btree ("parent_id");
  CREATE INDEX "saved_jobs_rels_path_idx" ON "saved_jobs_rels" USING btree ("path");
  CREATE INDEX "saved_jobs_rels_users_id_idx" ON "saved_jobs_rels" USING btree ("users_id");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_saved_jobs_fk" FOREIGN KEY ("saved_jobs_id") REFERENCES "public"."saved_jobs"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_saved_jobs_id_idx" ON "payload_locked_documents_rels" USING btree ("saved_jobs_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX "payload_locked_documents_rels_saved_jobs_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_saved_jobs_fk";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "saved_jobs_id";
  DROP TABLE "saved_jobs_rels" CASCADE;
  DROP TABLE "saved_jobs" CASCADE;`)
}
