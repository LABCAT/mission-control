import { describe, expect, it } from 'vitest'
// @ts-expect-error plain .mjs script, no types
import { scope } from './ci-scope.mjs'

describe('ci-scope (PJ-146)', () => {
  it('treats Markdown-only changes as docs-only and not site', () => {
    expect(scope(['docs/migration/plan.md', 'AGENTS.md', 'packages/launchpad/README.md'])).toEqual({ docs_only: true, site: false })
  })

  it.each([
    ['docs/features/catalogue.yaml'],
    ['docs/migration/usage-queries.sql'],
    ['pnpm-lock.yaml'],
    ['package.json'],
    ['.node-version'],
    ['apps/cms/src/migrations/20261201_x.ts'],
    ['packages/payload-jobs/src/orders.ts'],
    ['.github/workflows/mc-checks.yml'],
    ['.github/scripts/ci-scope.mjs'],
  ])('does not treat %s as docs-only', (file) => {
    expect(scope(['docs/a.md', file]).docs_only).toBe(false)
  })

  it.each([
    ['apps/vwok/src/pages/about.md'],
    ['apps/vwok/src/pages/about.mdx'],
    ['apps/vwok/src/content/posts/a.md'],
    ['packages/launchpad/demo/src/pages/about.md'],
    ['apps/vwok/public/notes.md'],
  ])('does not treat Markdown in %s as docs', (file) => {
    expect(scope([file]).docs_only).toBe(false)
  })

  it('runs Lighthouse for a Markdown page in the site', () => {
    expect(scope(['apps/vwok/src/pages/about.md'])).toEqual({ docs_only: false, site: true })
    expect(scope(['packages/launchpad/demo/src/pages/about.md'])).toEqual({ docs_only: false, site: true })
  })

  it('runs everything when the file list is empty', () => {
    expect(scope([])).toEqual({ docs_only: false, site: true })
    expect(scope(['', '  '])).toEqual({ docs_only: false, site: true })
  })

  it.each([
    ['apps/vwok/src/pages/index.astro'],
    ['apps/vwok/lighthouserc.json'],
    ['packages/launchpad/src/jobs/listing.ts'],
    ['packages/content-cache/src/index.ts'],
    ['packages/rocketship-payload/src/index.ts'],
    ['pnpm-lock.yaml'],
    ['pnpm-workspace.yaml'],
    ['package.json'],
    ['.node-version'],
    ['patches/x.patch'],
    ['tsconfig.base.json'],
    ['vitest.config.ts'],
    ['.github/workflows/mc-checks.yml'],
    ['.github/scripts/ci-scope.mjs'],
    ['something/unknown.txt'],
  ])('runs Lighthouse when %s changes', (file) => {
    expect(scope(['docs/a.md', file]).site).toBe(true)
  })

  it.each([
    ['apps/cms/src/payload.config.ts'],
    ['apps/cms/src/migrations/20261201_x.ts'],
    ['packages/payload-jobs/src/orders.ts'],
    ['packages/payload-xero/src/index.ts'],
    ['e2e/tests/journey.spec.ts'],
    ['tools/url-parity/src/index.ts'],
    ['scripts/features/report.mjs'],
    ['docs/features/catalogue.yaml'],
    ['.github/scripts/admin-smoke.mjs'],
    ['.github/workflows/preview.yml'],
  ])('skips Lighthouse when only %s changes', (file) => {
    expect(scope([file]).site).toBe(false)
  })

  it('runs Lighthouse when one site file hides among skippable ones', () => {
    expect(scope(['apps/cms/a.ts', 'e2e/b.ts', 'apps/vwok/src/x.astro']).site).toBe(true)
  })
})
