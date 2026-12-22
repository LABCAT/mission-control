// Source uses extensionless relative imports (resolved by bundler-style tooling in the
// monorepo). Node ESM and nodenext TypeScript need explicit extensions, so rewrite the
// emitted .js and .d.ts files to point at `./x.js`.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dist = new URL('../dist', import.meta.url).pathname
const spec = /(\bfrom\s+|\bimport\s+)(['"])(\.{1,2}\/[^'"]+?)\2/g

for (const name of readdirSync(dist)) {
  if (!name.endsWith('.js') && !name.endsWith('.d.ts')) continue
  const file = join(dist, name)
  const before = readFileSync(file, 'utf8')
  const after = before.replace(spec, (m, kw, q, path) =>
    /\.[cm]?js$/.test(path) ? m : `${kw}${q}${path}.js${q}`,
  )
  if (after !== before) writeFileSync(file, after)
}
