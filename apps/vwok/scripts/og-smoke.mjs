#!/usr/bin/env node
/**
 * Runtime smoke for the share-image route (PJ-105, S-250): starts the fixture CMS beside the
 * built Worker served through `astro preview`, requests `/og/home.png`, a live job card and a
 * public organisation card, and asserts 200, `image/png` and PNG dimensions of 1200x630.
 *
 *   pnpm --filter @mission-control/vwok smoke:og
 */
import { spawn } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { preview } from 'astro'

import { checkOgSmoke, OG_SMOKE_PATHS } from '../src/og-smoke.ts'

const appRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 120_000)

const fail = (message) => {
  console.error(`::error::og smoke: ${message}`)
  process.exitCode = 1
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })

/** Start the fixture CMS on an ephemeral port and return its port and the child process. */
const startCms = () =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(appRoot, 'scripts/lighthouse-cms.mjs'), '0'], {
      cwd: appRoot,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let output = ''
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error('the fixture CMS did not start in time'))
    }, 15_000)

    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`the fixture CMS exited before it was ready (code ${code})`))
    })
    child.stdout.on('data', (chunk) => {
      output += chunk
      const match = /127\.0\.0\.1:(\d+)/.exec(output)
      if (!match) return
      clearTimeout(timer)
      child.removeAllListeners('exit')
      resolve({ child, port: Number(match[1]) })
    })
  })

const stopChild = (child) =>
  new Promise((resolve) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve()
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, 5_000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })

const requestDeadline = AbortSignal.timeout(timeoutMs)

let cms
let server
try {
  if (!existsSync(join(appRoot, 'dist/server/wrangler.json'))) {
    throw new Error('no built Worker found in dist/server; run `astro build` first')
  }

  const cmsStarted = await startCms()
  cms = cmsStarted.child
  const base = `http://127.0.0.1:${await freePort()}`

  // `astro preview` reads `.dev.vars` from the build output; the fixture accepts any site key.
  writeFileSync(
    join(appRoot, 'dist/server/.dev.vars'),
    `CMS_URL=http://127.0.0.1:${cmsStarted.port}\nSITE_KEY=lighthouse-fixture\n`,
  )

  server = await preview({
    root: appRoot,
    site: base,
    server: { host: '127.0.0.1', port: Number(new URL(base).port) },
  })

  const responses = {}
  for (const path of OG_SMOKE_PATHS) {
    const response = await fetch(`${base}${path}`, { signal: requestDeadline })
    responses[path] = {
      bytes: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type') ?? '',
      status: response.status,
    }
  }

  const report = checkOgSmoke(responses)
  for (const line of report.lines) console.log(line)
  if (report.failures.length > 0) {
    for (const failure of report.failures) console.error(`::error::og smoke: ${failure}`)
    process.exitCode = 1
  } else {
    console.log(`Share image smoke passed on ${base} (${OG_SMOKE_PATHS.length} paths) @S-250`)
  }
} catch (error) {
  fail(error?.message ?? String(error))
} finally {
  // Leave promptly even if a preview child is slow to wind down; both children are stopped
  // first so no workerd or fixture process outlives a failed run.
  await Promise.race([server?.stop().catch(() => {}), new Promise((done) => setTimeout(done, 5_000))])
  await stopChild(cms)
  process.exit(process.exitCode ?? 0)
}
