import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const e2eRoot = join(here, '..')
export const repoRoot = join(e2eRoot, '..')

export const CMS_URL = 'http://localhost:8902'
export const MAIL_URL = 'http://127.0.0.1:8925'
export const TENANT = 'vwok'
export const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgres://orbit:orbit@localhost:5432/orbit_e2e'

export type Seed = { siteKey: string; staffEmail: string; staffPassword: string; tenantId: number }
/** What `scripts/stack.mjs` wrote when it seeded the throwaway database. */
export const readSeed = (): Seed => JSON.parse(readFileSync(join(e2eRoot, '.run', 'seed.json'), 'utf8')) as Seed
