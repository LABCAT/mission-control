import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * S-139: no secret is committed, logged or exposed to the public site.
 *
 * Four static checks run on every `pnpm test`: the tracked files hold no key or token, the example
 * env files hold no value, the public site's code never names a secret, and no log call prints
 * one. A fifth scans the built public bundle when a build exists (`pnpm --filter vwok build`), so
 * the claim "the public bundle has no keys" is checked on the real output, not only on the source.
 */

const root = resolve(import.meta.dirname, '../..')

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 })
  .toString()
  .split('\0')
  .filter(Boolean)

const TEXT = new Set(['', '.astro', '.cjs', '.css', '.example', '.html', '.js', '.json', '.jsonc', '.md', '.mjs', '.sh', '.sql', '.toml', '.ts', '.tsx', '.txt', '.yaml', '.yml'])
const SKIPPED = new Set(['pnpm-lock.yaml', 'package-lock.json'])

const read = (path: string): string => readFileSync(join(root, path), 'utf8')
const isText = (path: string): boolean =>
  TEXT.has(extname(path)) && !SKIPPED.has(path.split('/').pop() ?? '') && !path.endsWith('.d.ts')

/** Shapes that only a real credential has. Placeholders and prose do not match them. */
const SECRET_SHAPES: Record<string, RegExp> = {
  'AWS access key': /\bAKIA[0-9A-Z]{16}\b/,
  'Anthropic key': /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  'Cloudflare API token': /\b(?:cf|cloudflare)[_-]?(?:api[_-]?)?token["']?\s*[:=]\s*["'][A-Za-z0-9_-]{40}["']/i,
  'GitHub token': /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  'Google API key': /\bAIza[0-9A-Za-z_-]{35}\b/,
  'JSON web token': /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/,
  'Slack token': /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  'Stripe key': /\b[rs]k_live_[A-Za-z0-9]{10,}/,
  'a quoted secret assignment': /\b(?:api[_-]?key|client[_-]?secret|password|secret|token)["']?\s*[:=]\s*["'][A-Za-z0-9+/_=-]{24,}["']/i,
  'private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
}

/** A test fixture that is deliberately shaped like a credential, named by file and the shape it uses. */
const FIXTURES: readonly { file: RegExp; shape: string; why: string }[] = [
  {
    file: /^packages\/payload-cloudflare-analytics\/src\/[\w-]+\.test\.ts$/,
    shape: 'a quoted secret assignment',
    why: "the dummy value 'cf_analytics_super_secret' that those tests assert is never leaked",
  },
]

describe('no secret is committed @S-139', () => {
  it('finds the repo, so the scan cannot pass by reading nothing', () => {
    expect(tracked.length).toBeGreaterThan(500)
    expect(tracked.filter(isText).length).toBeGreaterThan(500)
  })

  it('has no key, token or private key in any tracked file', () => {
    const found: string[] = []

    for (const path of tracked.filter(isText)) {
      const text = read(path)
      for (const [name, shape] of Object.entries(SECRET_SHAPES)) {
        if (!shape.test(text)) continue
        if (FIXTURES.some((fixture) => fixture.file.test(path) && fixture.shape === name)) continue
        found.push(`${path}: ${name}`)
      }
    }

    expect(found).toEqual([])
  })

  it('recognises each shape, so a silent regex cannot pass the scan', () => {
    const samples: Record<string, string> = {
      'AWS access key': 'AKIA' + 'ABCDEFGHIJKLMNOP',
      'Anthropic key': 'sk-ant-' + 'a'.repeat(30),
      'Cloudflare API token': `CF_API_TOKEN = "${'a'.repeat(40)}"`,
      'GitHub token': 'ghp_' + 'a'.repeat(36),
      'Google API key': 'AIza' + 'a'.repeat(35),
      'JSON web token': ['eyJ' + 'a'.repeat(20), 'b'.repeat(20), 'c'.repeat(20)].join('.'),
      'Slack token': 'xoxb-' + '1234567890-abcdef',
      'Stripe key': 'sk_live_' + 'a'.repeat(20),
      'a quoted secret assignment': `const password = "${'a1'.repeat(14)}"`,
      'private key': '-----BEGIN ' + 'RSA PRIVATE KEY-----',
    }

    expect(Object.keys(samples).sort()).toEqual(Object.keys(SECRET_SHAPES).sort())
    for (const [name, sample] of Object.entries(samples)) expect(SECRET_SHAPES[name]?.test(sample), name).toBe(true)
  })

  it('tracks no env file with real values, only the .example files', () => {
    const envFiles = tracked.filter((path) => /(^|\/)(\.env|\.dev\.vars)[^/]*$/.test(path))

    expect(envFiles.length).toBeGreaterThan(0)
    for (const path of envFiles) expect(path, path).toMatch(/\.example$/)
  })

  it('leaves every secret blank in the .example env files', () => {
    // Local development values that are the same for everyone, and so are not secrets.
    const LOCAL = /^(?:DATABASE_URL=postgres:\/\/orbit:orbit@localhost:\d+\/\w+|PAYLOAD_SECRET=change-me[\w-]*|[A-Z_]*(?:URI|URL)=https?:\/\/[^\s]*)$/
    const filled: string[] = []

    for (const path of tracked.filter((file) => /\.example$/.test(file))) {
      for (const line of read(path).split('\n')) {
        const assignment = line.trim()
        if (!assignment || assignment.startsWith('#') || !assignment.includes('=')) continue
        // `PUBLIC_*` values are meant for the browser: Turnstile's published always-pass test key.
        if (/=\s*$/.test(assignment) || LOCAL.test(assignment) || assignment.startsWith('PUBLIC_')) continue
        filled.push(`${path}: ${assignment.split('=')[0]}`)
      }
    }

    expect(filled).toEqual([])
  })

  it('declares no secret as a plain variable in a wrangler config', () => {
    const configs = tracked.filter((path) => /(^|\/)wrangler\.jsonc?$/.test(path))
    expect(configs.length).toBeGreaterThan(0)

    for (const path of configs) {
      const vars = /"vars"\s*:\s*\{([^}]*)\}/s.exec(read(path))?.[1] ?? ''
      expect(vars, path).not.toMatch(/SECRET|TOKEN|PASSWORD|PRIVATE|API_?KEY|SITE_KEY|ENCRYPTION/i)
    }
  })
})

/** Names of values that exist only on the server. A page or a browser script must never read one. */
const SERVER_ONLY = /\b(?:PAYLOAD_SECRET|SITE_KEY|TURNSTILE_SECRET_KEY|XERO_[A-Z_]*(?:SECRET|KEY)|[A-Z_]*_API_TOKEN|SMTP_[A-Z_]*(?:PASSWORD|SECRET))\b/

const walk = (dir: string, accept: (path: string) => boolean): string[] =>
  readdirSync(dir).flatMap((name) => {
    if (name === 'node_modules' || name === 'dist' || name === '.astro') return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path, accept) : accept(path) ? [path] : []
  })

describe('the public site never reads a secret @S-139', () => {
  // The frontmatter of an `.astro` file runs on the server and never reaches the browser, so a
  // page may read `SITE_KEY` there to call the CMS. Everything after it, the template, its
  // `<script>` blocks and `define:vars`, is what a visitor receives, so no secret is named there.
  const browserPart = (source: string): string => source.replace(/^---\r?\n[\s\S]*?\r?\n---/, '')
  const pages = [
    ...walk(join(root, 'apps/vwok/src'), (path) => path.endsWith('.astro')),
    ...walk(join(root, 'packages/launchpad/src'), (path) => path.endsWith('.astro')),
  ]

  it('finds the pages, so the scan cannot pass by reading nothing', () => {
    expect(pages.length).toBeGreaterThan(20)
  })

  it('names no secret in any page or component', () => {
    const offenders = pages.filter((path) => SERVER_ONLY.test(browserPart(readFileSync(path, 'utf8'))))

    expect(offenders.map((path) => path.slice(root.length + 1))).toEqual([])
  })

  it('sees a secret in the template, so the frontmatter exemption cannot hide one', () => {
    const page = '---\nconst key = env.SITE_KEY\n---\n<script define:vars={{ key: env.SITE_KEY }}></script>'

    expect(SERVER_ONLY.test(browserPart(page))).toBe(true)
    expect(SERVER_ONLY.test(browserPart('---\nconst key = env.SITE_KEY\n---\n<p>hi</p>'))).toBe(false)
  })

  it('hydrates no component with client:* props, so nothing server-side is serialised to a page', () => {
    const hydrated = pages.filter((path) => /\sclient:(?:idle|load|media|only|visible)\b/.test(readFileSync(path, 'utf8')))

    expect(hydrated.map((path) => path.slice(root.length + 1))).toEqual([])
  })

  it('only exposes variables prefixed PUBLIC_ through import.meta.env', () => {
    const sources = walk(join(root, 'apps/vwok/src'), (path) => /\.(?:astro|ts)$/.test(path) && !path.includes('.test.'))
    const reads = sources.flatMap((path) =>
      [...readFileSync(path, 'utf8').matchAll(/import\.meta\.env\.([A-Z_]+)/g)].map((match) => `${path.slice(root.length + 1)}: ${match[1]}`),
    )

    expect(reads.filter((read) => !/: (?:PUBLIC_[A-Z_]+|DEV|PROD|MODE|SSR|BASE_URL|SITE)$/.test(read))).toEqual([])
  })
})

/** The body of every `logger.x(…)` and `console.x(…)` call in a source, found by matching its parentheses. */
const logCalls = (source: string): string[] => {
  const calls: string[] = []
  for (const match of source.matchAll(/\b(?:logger|console)\.(?:debug|error|info|log|warn)\(/g)) {
    let depth = 1
    let index = match.index + match[0].length
    const start = index
    while (index < source.length && depth > 0) {
      const char = source[index]
      if (char === '(') depth += 1
      else if (char === ')') depth -= 1
      index += 1
    }
    calls.push(source.slice(start, index - 1))
  }

  return calls
}

/**
 * True when a log call's code passes a credential. `err: error` is how the code logs a failure; it
 * carries a message, never a request. Only an identifier that names a credential is a problem, so
 * words inside message text are not matched, but a `${...}` placed in a message is.
 */
const printsCredential = (call: string): boolean => {
  const CREDENTIAL = /(?:^\s*|[,:{(]\s*|\.)(?:access[_-]?token|api[_-]?key|authorization|cookie|passw(?:or)?d|refresh[_-]?token|secret|token|turnstile[_-]?token)\b(?!\s*:)/i
  const code = call.replace(/(['"`])(?:\\.|(?!\1)[^\\$])*\1/g, '""')

  return CREDENTIAL.test(code) || /\$\{[^}]*(?:token|secret|passw|cookie|authorization)/i.test(call)
}

describe('logs never print a secret @S-139', () => {
  const sources = tracked.filter(
    (path) => /^(?:apps|packages)\/.*\.(?:astro|ts|tsx)$/.test(path) && !/\.test\.tsx?$/.test(path) && !path.endsWith('.d.ts'),
  )

  it('finds log calls, so the scan cannot pass by reading nothing', () => {
    const count = sources.reduce((total, path) => total + logCalls(read(path)).length, 0)
    expect(count).toBeGreaterThan(30)
  })

  it('names no password, token, secret, cookie or authorization value in any log call', () => {
    const offenders: string[] = []

    for (const path of sources) {
      for (const call of logCalls(read(path))) {
        if (printsCredential(call)) offenders.push(`${path}: ${call.trim().slice(0, 80)}`)
      }
    }

    expect(offenders).toEqual([])
  })

  it('catches a credential in a log call and lets an ordinary one through', () => {
    const logged = (code: string) => logCalls(code).map(printsCredential)

    expect(logged('logger.error({ err: error, token })')).toEqual([true])
    expect(logged('logger.info(`signed in ${user.password}`)')).toEqual([true])
    expect(logged('console.log(req.headers.authorization)')).toEqual([true])
    expect(logged("logger.warn({ cookie: request.cookie }, 'x')")).toEqual([true])
    expect(logged("logger.error({ err: error, msg: 'checkout: failed' })")).toEqual([false])
    expect(logged("logger.error('account-auth: tenant x has no domain for reset links')")).toEqual([false])
    expect(logged("logger.error({ code, source, sourceId }, 'xero invoice sync failed')")).toEqual([false])
    expect(logged('logger.info(`a ${foo(bar(1))} b`); logger.error(token)')).toEqual([false, true])
  })

  it('does not log a request, its headers or its body', () => {
    const offenders: string[] = []

    for (const path of sources) {
      for (const call of logCalls(read(path))) {
        if (/\b(?:req|request)\.(?:body|headers|data)\b|\bheaders\b|\bformData\b/.test(call)) offenders.push(`${path}: ${call.trim().slice(0, 80)}`)
      }
    }

    expect(offenders).toEqual([])
  })
})

describe('the built public bundle holds no secret @S-139', () => {
  const built = join(root, 'apps/vwok/dist')

  // The build is not part of `pnpm test`, so this runs where one exists: after `pnpm --filter vwok
  // build`. It reads the browser assets only; the server entry is allowed to name its bindings.
  it.runIf(existsSync(join(built, 'client')))('has no key shape and no server-only name in any browser asset', () => {
    const assets = walk(join(built, 'client'), (path) => /\.(?:css|html|js|json|map|mjs|txt|xml)$/.test(path))
    expect(assets.length).toBeGreaterThan(0)

    const found: string[] = []
    for (const path of assets) {
      const text = readFileSync(path, 'utf8')
      if (SERVER_ONLY.test(text)) found.push(`${path.slice(root.length + 1)}: names a server-only value`)
      for (const [name, shape] of Object.entries(SECRET_SHAPES)) {
        if (shape.test(text)) found.push(`${path.slice(root.length + 1)}: ${name}`)
      }
    }

    expect(found).toEqual([])
  })
})
