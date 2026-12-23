import { getPayload } from 'payload'

import { runAlertDigest } from '@mission-control/payload-jobs-alerts'

import config from '../payload.config'

/**
 * Runs the job alert digest once for the PJ-71 journey test, the same `runAlertDigest` the hourly
 * task calls. The task itself only runs at the tenant's digest hour and `handleSchedules` queues
 * it for the next tick, so a test cannot wait for it; this pins "now" to a few hours ahead, which
 * is past the digest hour on the next local day, so every confirmed daily alert is due.
 *
 * `E2E_SEED_CONFIRM=1 DATABASE_URL=… pnpm --filter cms exec payload run src/seed/e2e-digest.ts`
 * Local database only, like `seed/e2e.ts`.
 */
if (process.env.E2E_SEED_CONFIRM !== '1') {
  throw new Error('Refusing to run the e2e digest. Set E2E_SEED_CONFIRM=1.')
}
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? '')) {
  throw new Error('Refusing to run: the e2e digest only runs against a local database.')
}

const payload = await getPayload({ config })

try {
  // Two days ahead is a day after the alert was created, whatever time the test runs. Noon UTC
  // is the afternoon or evening in every time zone a tenant uses, so it is past the digest hour
  // too: without pinning it, a run in the early hours (local) found no alert due.
  const now = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000)
  now.setUTCHours(12, 0, 0, 0)
  const results = await runAlertDigest(payload, { now, secret: payload.secret })
  // The test reads this line.
  console.log(`E2E_DIGEST ${JSON.stringify(results)}`)
} finally {
  await payload.destroy()
}
