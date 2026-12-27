/**
 * Only a single, explicitly local Postgres is allowed for tests. Never accept a hosted
 * endpoint (Neon or otherwise), TLS options that imply a remote server, or an arbitrary
 * database name — the fixture creates and drops schemas inside this database, so it must
 * be disposable by construction.
 */
export function localTestPostgresUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Invalid disposable PostgreSQL test URL')
  }
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)
  const sslmode = parsed.searchParams.get('sslmode')
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !loopback ||
    !parsed.port ||
    parsed.pathname !== '/cognexa_test' ||
    parsed.hash ||
    (sslmode !== null && sslmode !== 'disable') ||
    [...parsed.searchParams.keys()].some((key) => key !== 'sslmode')
  ) {
    throw new Error('Tests require a disposable loopback PostgreSQL URL for the cognexa_test database')
  }
  return parsed.toString()
}
