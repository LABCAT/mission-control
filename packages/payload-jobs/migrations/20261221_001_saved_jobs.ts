import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    CREATE TABLE "saved-jobs" (
      "id" serial PRIMARY KEY NOT NULL,
      "user_id" integer NOT NULL,
      "job_id" integer NOT NULL,
      "tenant_id" integer NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,

      CONSTRAINT "saved-jobs_user_id_job_id_tenant_id_key" UNIQUE ("user_id", "job_id", "tenant_id"),

      CONSTRAINT "saved-jobs_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
      CONSTRAINT "saved-jobs_job_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action,
      CONSTRAINT "saved-jobs_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action
    )

    CREATE INDEX "saved-jobs_tenant_idx" ON "saved-jobs" USING btree ("tenant_id")
    CREATE INDEX "saved-jobs_user_idx" ON "saved-jobs" USING btree ("user_id")
    CREATE INDEX "saved-jobs_job_idx" ON "saved-jobs" USING btree ("job_id")
  `)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "saved-jobs_job_idx"
    DROP INDEX IF EXISTS "saved-jobs_user_idx"
    DROP INDEX IF EXISTS "saved-jobs_tenant_idx"
    DROP TABLE "saved-jobs" CASCADE
  `)
}
