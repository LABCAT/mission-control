import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'account-verify-email' BEFORE 'alert-confirm';
  ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'account-password-reset' BEFORE 'alert-confirm';
  ALTER TYPE "public"."enum_email_templates_event" ADD VALUE IF NOT EXISTS 'account-welcome' BEFORE 'alert-confirm';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Postgres cannot drop an enum label. Narrowing the enum would fail, or need rows deleted, once a
  // tenant has saved a template for one of these events, so the labels stay. They are unused
  // without the code, and `up` is idempotent (IF NOT EXISTS), so up, down, up is stable.
}
