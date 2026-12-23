// mission-control: legacy vs new count report (PJ-68). Run with `pnpm wp-verify --tenant <slug>`.
// Read-only: it dry-runs the importers and counts documents, it never writes.
import { registry, runVerifyCli } from '@mission-control/payload-wp-import'
import { getPayload } from 'payload'

import config from './payload.config'

// `payload run <script> [args]` keeps the arguments after the script path.
const argv = process.argv.slice(process.argv.findIndex((arg) => /wp-verify\.ts$/.test(arg)) + 1)

const payload = await getPayload({ config })
let code = 1
try {
  code = await runVerifyCli({ argv, payload: payload as never, registry })
} finally {
  await payload.destroy()
}
process.exit(code)
