import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'account-sign-in-code' BEFORE 'account-welcome';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Postgres cannot drop an enum label. Narrowing the enum would fail, or need rows deleted, once a
  // tenant has saved a template for this event, so the label stays. It is unused without the code,
  // and `up` is idempotent (IF NOT EXISTS), so up, down, up is stable. Additive only.
}
