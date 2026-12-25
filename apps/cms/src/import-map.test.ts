import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { BACKUPS_VIEW_COMPONENT_PATH } from '../../../packages/payload-backups/src/index'
import { ALERT_RUNS_NOTICE_COMPONENT_PATH } from '../../../packages/payload-jobs-alerts/src/alert-runs'
import * as admin from '../../../packages/payload-jobs/src/admin'

describe('admin import map @S-116', () => {
  it('has an entry for every payload-jobs admin component, so none silently fails to render', () => {
    const map = readFileSync(new URL('./app/_payload/importMap.js', import.meta.url), 'utf8')
    const paths = Object.entries(admin)
      .filter(([name, value]) => name.endsWith('_COMPONENT_PATH') && typeof value === 'string')
      .map(([, value]) => value as string)

    expect(paths).toContain(admin.REJECT_JOB_BUTTON_COMPONENT_PATH)
    for (const path of paths) expect(map, `${path} is missing: run pnpm generate:importmap in apps/cms`).toContain(`"${path}"`)
  })

  it('has an entry for the alert run log warning @S-090', () => {
    const map = readFileSync(new URL('./app/_payload/importMap.js', import.meta.url), 'utf8')

    expect(map, 'run pnpm generate:importmap in apps/cms').toContain(`"${ALERT_RUNS_NOTICE_COMPONENT_PATH}"`)
  })

  it('has an entry for the backups status page @S-403', () => {
    const map = readFileSync(new URL('./app/_payload/importMap.js', import.meta.url), 'utf8')

    expect(map, 'run pnpm generate:importmap in apps/cms').toContain(`"${BACKUPS_VIEW_COMPONENT_PATH}"`)
  })
})
