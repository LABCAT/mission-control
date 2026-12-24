import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_tenants_email_transport_provider" AS ENUM('cloudflare', 'smtp');
  CREATE TYPE "public"."enum_tenants_email_transport_smtp_secure" AS ENUM('starttls', 'tls');
  CREATE TYPE "public"."enum_tenants_email_transport_smtp_auth" AS ENUM('password', 'xoauth2');
  ALTER TABLE "tenants" ADD COLUMN "email_transport_provider" "enum_tenants_email_transport_provider" DEFAULT 'cloudflare';
  ALTER TABLE "tenants" ADD COLUMN "email_transport_smtp_host" varchar DEFAULT 'smtp.gmail.com';
  ALTER TABLE "tenants" ADD COLUMN "email_transport_smtp_port" numeric DEFAULT 587;
  ALTER TABLE "tenants" ADD COLUMN "email_transport_smtp_secure" "enum_tenants_email_transport_smtp_secure" DEFAULT 'starttls';
  ALTER TABLE "tenants" ADD COLUMN "email_transport_smtp_auth" "enum_tenants_email_transport_smtp_auth" DEFAULT 'password';
  ALTER TABLE "tenants" ADD COLUMN "email_transport_smtp_username" varchar;
  ALTER TABLE "tenants" ADD COLUMN "email_transport_smtp_credentials_saved" boolean DEFAULT false;
  ALTER TABLE "tenants" ADD COLUMN "email_transport_smtp_encrypted" varchar;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "tenants" DROP COLUMN "email_transport_provider";
  ALTER TABLE "tenants" DROP COLUMN "email_transport_smtp_host";
  ALTER TABLE "tenants" DROP COLUMN "email_transport_smtp_port";
  ALTER TABLE "tenants" DROP COLUMN "email_transport_smtp_secure";
  ALTER TABLE "tenants" DROP COLUMN "email_transport_smtp_auth";
  ALTER TABLE "tenants" DROP COLUMN "email_transport_smtp_username";
  ALTER TABLE "tenants" DROP COLUMN "email_transport_smtp_credentials_saved";
  ALTER TABLE "tenants" DROP COLUMN "email_transport_smtp_encrypted";
  DROP TYPE "public"."enum_tenants_email_transport_provider";
  DROP TYPE "public"."enum_tenants_email_transport_smtp_secure";
  DROP TYPE "public"."enum_tenants_email_transport_smtp_auth";`)
}
