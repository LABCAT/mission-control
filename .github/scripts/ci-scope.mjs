#!/usr/bin/env node
// PJ-146: decides which heavy mc-checks jobs a pull request needs, from its changed files.
//   git diff --name-only --no-renames HEAD^1 HEAD | .github/scripts/ci-scope.mjs
// Prints `docs_only=<bool>` and `site=<bool>` (GITHUB_OUTPUT format).
//   docs_only: every changed file is Markdown, so no check can see the change.
//   site:      the change can affect what the public site (apps/vwok) serves, i.e. Lighthouse.
// Both fail safe: an empty list, an unknown path or any doubt means "run" (docs_only=false, site=true).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Nothing reads a Markdown file as input (docs/features/catalogue.yaml is YAML, so it is not docs-only),
// except where a framework does: Astro serves `.md`/`.mdx` under src/pages and src/content as routes.
// So Markdown only counts as docs outside any src/, pages/, content/, public/ or demo/ directory.
const MARKDOWN = /\.mdx?$/i
const FRAMEWORK_DIR = /(^|\/)(src|pages|content|public|demo)\//
const isDocs = (f) => MARKDOWN.test(f) && !FRAMEWORK_DIR.test(f)

// Paths the vwok build and its Lighthouse run provably do not use. Anything not matched, such as
// the lockfile, root config, .node-version, patches/, mc-checks.yml, apps/vwok or the three
// packages vwok imports (launchpad, content-cache, rocketship-payload), runs Lighthouse.
const NOT_SITE = [
  /^docs\//,
  /^e2e\//,
  /^tools\//,
  /^scripts\//,
  // apps/cms is only a type-only import in launchpad (erased at build); the fixture CMS is in apps/vwok/scripts.
  /^apps\/cms\//,
  /^packages\/(?!launchpad\/|content-cache\/|rocketship-payload\/)[^/]+\//,
  /^\.github\/scripts\/(?!ci-scope\.)/,
  /^\.github\/workflows\/(?!mc-checks\.yml$)/,
]

export function scope(files) {
  const list = files.map((f) => f.trim()).filter(Boolean)
  if (list.length === 0) return { docs_only: false, site: true }
  const docsOnly = list.every(isDocs)
  const site = !list.every((f) => isDocs(f) || NOT_SITE.some((re) => re.test(f)))
  return { docs_only: docsOnly, site }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { docs_only, site } = scope(readFileSync(0, 'utf8').split('\n'))
  console.log(`docs_only=${docs_only}\nsite=${site}`)
}
