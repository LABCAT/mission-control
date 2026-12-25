import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const example = readFileSync(resolve(__dirname, '../.dev.vars.example'), 'utf8')
const config = readFileSync(resolve(__dirname, './payload.config.ts'), 'utf8')

describe('.dev.vars.example documents the secrets the config reads @S-324', () => {
  it('lists TURNSTILE_SECRET_KEY, which form submission needs to verify a token', () => {
    expect(config).toContain('TURNSTILE_SECRET_KEY')
    expect(example).toMatch(/^# TURNSTILE_SECRET_KEY=$/m)
  })

  it('lists every BACKUP_ variable the backups read, commented out so nothing is required @S-401', () => {
    expect(config).toContain('BACKUP_ENV_NAMES')
    for (const name of [
      'BACKUP_S3_ENDPOINT',
      'BACKUP_S3_BUCKET',
      'BACKUP_S3_ACCESS_KEY_ID',
      'BACKUP_S3_SECRET_ACCESS_KEY',
      'BACKUP_ENCRYPTION_KEY',
      'BACKUP_S3_REGION',
      'BACKUP_S3_PREFIX',
      'BACKUP_ALERT_EMAIL',
      'BACKUP_HOUR_UTC',
    ]) {
      expect(example).toMatch(new RegExp(`^# ${name}=`, 'm'))
    }
  })
})
