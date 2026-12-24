import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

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
})
