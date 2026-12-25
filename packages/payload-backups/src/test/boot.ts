import { postgresAdapter } from '@payloadcms/db-postgres'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { buildConfig, getPayload, type CollectionConfig, type GlobalConfig, type Payload, type Plugin } from 'payload'

import { backupRunsCollection } from '../collection'

let boots = 0

const open = { create: () => true, delete: () => true, read: () => true, update: () => true }

export const orgs: CollectionConfig = {
  slug: 'orgs',
  access: open,
  fields: [
    { name: 'name', type: 'text', required: true },
    // A cycle with users.org, and a required single relationship: restore order must not matter.
    { name: 'owner', type: 'relationship', relationTo: 'users', required: true },
    { name: 'parent', type: 'relationship', relationTo: 'orgs' },
  ],
}

export const users: CollectionConfig = {
  slug: 'users',
  access: open,
  auth: { tokenExpiration: 3600 },
  fields: [
    { name: 'role', type: 'select', defaultValue: 'user', options: ['super-admin', 'user'] },
    { name: 'org', type: 'relationship', relationTo: 'orgs' },
    { name: 'nickname', type: 'text', localized: true },
  ],
}

export const posts: CollectionConfig = {
  slug: 'posts',
  access: open,
  fields: [
    { name: 'title', type: 'text', localized: true, required: true },
    { name: 'author', type: 'relationship', relationTo: 'users', required: true },
    { name: 'related', type: 'relationship', hasMany: true, relationTo: ['users', 'orgs'] },
    { name: 'meta', type: 'group', fields: [{ name: 'note', type: 'text' }, { name: 'editor', type: 'relationship', relationTo: 'users' }] },
    { name: 'links', type: 'array', fields: [{ name: 'label', type: 'text' }, { name: 'target', type: 'relationship', relationTo: 'orgs' }] },
    { name: 'body', type: 'richText' },
  ],
}

export const pages: CollectionConfig = {
  slug: 'pages',
  access: open,
  fields: [{ name: 'title', type: 'text', required: true }, { name: 'author', type: 'relationship', relationTo: 'users' }],
  versions: { drafts: true },
}

export const site: GlobalConfig = {
  slug: 'site',
  access: { read: () => true, update: () => true },
  fields: [
    { name: 'tagline', type: 'text', localized: true },
    { name: 'owner', type: 'relationship', relationTo: 'users' },
  ],
}

/** A Payload with the fixture collections, in a schema of its own. */
export const bootBackupPayload = async (plugin?: Plugin): Promise<{ destroy: () => Promise<void>; payload: Payload }> => {
  const url = process.env.TEST_DATABASE_URL
  if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable Postgres database before running integration tests')
  process.env.PAYLOAD_FORCE_DRIZZLE_PUSH = 'true'
  const n = ++boots
  const schemaName = `mc_test_bk_${n}_${Math.random().toString(36).slice(2, 8)}`
  const config = await buildConfig({
    admin: { user: 'users' },
    auth: { passwordHashIterations: 100000 },
    collections: [users, orgs, posts, pages, ...(plugin ? [] : [backupRunsCollection('backup-runs', () => true)])],
    ...(plugin ? { plugins: [plugin] } : {}),
    db: postgresAdapter({ pool: { connectionString: url, max: 10 }, push: true, schemaName }),
    editor: lexicalEditor(),
    globals: [site],
    localization: { defaultLocale: 'en', fallback: true, locales: ['en', 'mi'] },
    secret: 'test-secret',
  })
  const payload = await getPayload({ config, key: `backup-test-${n}` })

  return {
    destroy: async () => {
      const db = payload.db as unknown as { pool: { query: (sql: string) => Promise<unknown> } }
      await db.pool.query(`drop schema if exists "${schemaName}" cascade`)
      await payload.destroy()
    },
    payload,
  }
}
