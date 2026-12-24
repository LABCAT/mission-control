import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "orders" ADD COLUMN "overdue_since" timestamp(3) with time zone;
  CREATE INDEX "orders_overdue_since_idx" ON "orders" USING btree ("overdue_since");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX "orders_overdue_since_idx";
  ALTER TABLE "orders" DROP COLUMN "overdue_since";`)
}
