/**
 * The e2e seed and digest scripts write to, and read from, a database they are pointed at. They
 * run only against a throwaway local database whose name ends in `_e2e`, so they can never touch
 * Neon, production or the development database. The URL is parsed, not pattern-matched: a remote
 * URL that merely contains `@localhost` somewhere (a query string, a password) is refused.
 */
export const assertLocalE2eDatabase = (databaseUrl: string | undefined, who: string): void => {
  let parsed: URL
  try {
    parsed = new URL(databaseUrl ?? '')
  } catch {
    throw new Error(`Refusing to ${who}: DATABASE_URL is not a valid URL.`)
  }

  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ''))
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || !name.endsWith('_e2e')) {
    throw new Error(
      `Refusing to ${who}: it only runs against a local database whose name ends in _e2e (got ${parsed.hostname}/${name}).`,
    )
  }
}
