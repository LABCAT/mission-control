import { defineConfig, devices } from '@playwright/test'

const ci = !!process.env.CI

// One browser, one worker: the journey is a single story that builds on itself, and the stack is
// one CMS with one throwaway database. Waits are on the page (web-first assertions) and on the
// inbox (`expect.poll`), never fixed sleeps.
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0, // a retry would rerun a journey that has already changed the database
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: ci ? [['github'], ['html', { open: 'never' }], ['list']] : [['list']],
  outputDir: './test-results',
  use: {
    baseURL: 'http://localhost:4321',
    ...devices['Desktop Chrome'],
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    // A machine with its own Chromium (for example a cloud sandbox) can point at it.
    launchOptions: process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {},
  },
  webServer: {
    command: 'node scripts/stack.mjs',
    url: 'http://localhost:4321/jobs',
    reuseExistingServer: false,
    timeout: 900_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  },
})
