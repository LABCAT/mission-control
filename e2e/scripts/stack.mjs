// The local stack for the journey test (PJ-71): a THROWAWAY Postgres database, the real CMS
// (Payload on workerd, `vite dev`), the real vwok site (`astro dev`) and a dev inbox for email.
// Playwright starts this as its web server and waits for the site; Ctrl+C or the end of the run
// stops everything it started.
//
//   E2E_DATABASE_URL   postgres://user:pass@localhost:5432/<name>_e2e   (default: orbit_e2e on :5432)
//
// The database is dropped and rebuilt on every run, so the URL must be local and its name must
// end in `_e2e`: that can never be Neon, production or the development database.
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const runDir = join(root, 'e2e', '.run')
const ports = { cms: 8902, mail: 8925, site: 4321 }
const TURNSTILE_SITE_KEY = '1x00000000000000000000AA' // Cloudflare's documented test keys: always pass
const TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA'

const databaseUrl = process.env.E2E_DATABASE_URL ?? 'postgres://orbit:orbit@localhost:5432/orbit_e2e'
const parsed = new URL(databaseUrl)
const databaseName = parsed.pathname.slice(1)
if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !databaseName.endsWith('_e2e')) {
  console.error(`Refusing to run: E2E_DATABASE_URL must be a local database whose name ends in _e2e (got ${parsed.hostname}/${databaseName}).`)
  process.exit(1)
}
const adminUrl = new URL(databaseUrl)
adminUrl.pathname = '/postgres'

mkdirSync(join(runDir, 'logs'), { recursive: true })
// One local KV directory for the CMS and the site, as production binds one `CONTENT_CACHE`
// namespace (PJ-41): without it a CMS write bumps a version the site never reads, and a page the
// journey has already seen stays cached. It is throwaway state under the git-ignored run folder.
const kvDir = join(runDir, 'kv')
rmSync(kvDir, { force: true, recursive: true })
mkdirSync(kvDir, { recursive: true })
const payloadSecret = 'e2e-throwaway-secret-not-for-anything-real'
const baseEnv = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  PAYLOAD_SECRET: payloadSecret,
  // workerd reads the database from the Hyperdrive binding; point it at the throwaway one.
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: databaseUrl,
  E2E_SEED_CONFIRM: '1',
  E2E_KV_PERSIST: kvDir,
}

const step = (name, command, args, env = {}) => {
  console.log(`> ${name}`)
  const log = openSync(join(runDir, 'logs', `${name.replace(/\W+/g, '-')}.log`), 'w')
  const result = spawnSync(command, args, { cwd: root, env: { ...baseEnv, ...env }, stdio: ['ignore', log, log] })
  if (result.status !== 0) {
    console.error(`Step "${name}" failed (exit ${result.status}). See e2e/.run/logs.`)
    process.exit(1)
  }
}

// 1. A fresh database.
const sql = (statement) =>
  spawnSync('psql', [adminUrl.toString(), '-v', 'ON_ERROR_STOP=1', '-c', statement], { encoding: 'utf8' })
for (const statement of [`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`, `CREATE DATABASE "${databaseName}"`]) {
  const result = sql(statement)
  if (result.status !== 0) {
    console.error(result.stderr || result.error)
    process.exit(1)
  }
}

// 2. Schema and seed (Dev schema push is off, so migrations build the schema, as in production).
step('migrate', 'pnpm', ['--filter', 'cms', 'payload', 'migrate'])
step('seed-tenants', 'pnpm', ['--filter', 'cms', 'seed:tenants'], { SEED_TENANTS_CONFIRM: '1' })
step('seed-locations', 'pnpm', ['--filter', 'cms', 'seed:locations'], {
  SEED_LOCATIONS_CONFIRM: '1',
  SEED_LOCATIONS_TENANT: 'vwok',
})
// The contact page (PJ-139): the form block and the map, as on production.
step('seed-contact', 'pnpm', ['--filter', 'cms', 'seed:contact'], { SEED_CONTACT_CONFIRM: '1', SEED_CONTACT_TENANT: 'vwok' })
const seedFile = join(runDir, 'seed.json')
step('seed-e2e', 'pnpm', ['--filter', 'cms', 'seed:e2e', seedFile])
const seed = JSON.parse(readFileSync(seedFile, 'utf8'))

// 3. Worker variables. `.dev.vars` is git-ignored; a developer's own file is put back on exit.
const devVars = []
const writeDevVars = (path, text) => {
  if (existsSync(path)) {
    copyFileSync(path, `${path}.e2e-backup`)
    devVars.push({ backup: `${path}.e2e-backup`, path })
  } else devVars.push({ path })
  writeFileSync(path, text)
}
const restoreDevVars = () => {
  for (const { backup, path } of devVars) {
    if (backup) copyFileSync(backup, path)
    else rmSync(path, { force: true })
    if (backup) rmSync(backup, { force: true })
  }
}
writeDevVars(
  join(root, 'apps/cms/.dev.vars'),
  [
    `DATABASE_URL=${databaseUrl}`,
    `PAYLOAD_SECRET=${payloadSecret}`,
    // Mail never leaves the machine: redirect-all is on, and the capture URL is the dev inbox.
    'ENVIRONMENT=e2e',
    'EMAIL_REDIRECT_TO=inbox@e2e.invalid',
    `E2E_MAIL_CAPTURE_URL=http://127.0.0.1:${ports.mail}/emails`,
    `TURNSTILE_SECRET_KEY=${TURNSTILE_SECRET_KEY}`,
    '',
  ].join('\n'),
)
writeDevVars(
  join(root, 'apps/vwok/.dev.vars'),
  [
    `CMS_URL=http://localhost:${ports.cms}`,
    `SITE_KEY=${seed.siteKey}`,
    `PUBLIC_TURNSTILE_SITE_KEY=${TURNSTILE_SITE_KEY}`,
    '',
  ].join('\n'),
)

// 4. The long-running processes.
const children = []
const start = (name, command, args, env = {}, { detaches = false } = {}) => {
  const log = openSync(join(runDir, 'logs', `${name}.log`), 'w')
  const child = spawn(command, args, { cwd: root, env: { ...baseEnv, ...env }, stdio: ['ignore', log, log] })
  child.on('exit', (code, signal) => {
    // `astro dev` hands over to a background daemon when it detects an agent shell and exits 0.
    if (detaches && code === 0) return
    if (!stopping) {
      console.error(`${name} stopped on its own (code ${code}, signal ${signal}). See e2e/.run/logs/${name}.log`)
      stop(1)
    }
  })
  children.push(child)
}
let stopping = false
const stop = (code = 0) => {
  stopping = true
  for (const child of children) child.kill('SIGTERM')
  spawnSync('pnpm', ['--filter', '@mission-control/vwok', 'exec', 'astro', 'dev', 'stop'], { cwd: root, stdio: 'ignore' })
  restoreDevVars()
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0))

start('mail', process.execPath, [join(root, 'e2e/scripts/mail-server.mjs'), String(ports.mail)])
start('cms', 'pnpm', ['--filter', 'cms', 'dev'])

const waitFor = async (url, accept, timeoutMs) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
      if (accept(response)) return
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 1500))
  }
  console.error(`Timed out waiting for ${url}`)
  stop(1)
}
// The CMS answers 401 for a tenant route without a key once Payload has booted.
await waitFor(`http://localhost:${ports.cms}/api/tenants/vwok/account/me`, (r) => r.status === 401, 240_000)
start('site', 'pnpm', ['--filter', '@mission-control/vwok', 'exec', 'astro', 'dev', '--port', String(ports.site), '--host', 'localhost'], {}, { detaches: true })
await waitFor(`http://localhost:${ports.site}/jobs`, (r) => r.status < 500, 240_000)
console.log(`stack ready: site http://localhost:${ports.site}, cms http://localhost:${ports.cms}, inbox http://127.0.0.1:${ports.mail}`)
setInterval(() => {}, 1 << 30)
