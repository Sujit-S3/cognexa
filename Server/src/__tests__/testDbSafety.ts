/**
 * Only a single, explicitly local mongod is allowed. Never accept Atlas, credentials,
 * alternative authentication databases, replica discovery, or arbitrary URI options.
 */
export function localTestMongoUri(uri: string, explicit = true): string {
  let parsed: URL
  try {
    parsed = new URL(uri)
  } catch {
    throw new Error('Invalid disposable MongoDB test URI')
  }
  if (
    parsed.protocol !== 'mongodb:' ||
    parsed.hostname !== '127.0.0.1' ||
    !parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (explicit ? parsed.pathname !== '/cognexa-test' : !['', '/'].includes(parsed.pathname))
  ) {
    throw new Error('Tests require a disposable loopback MongoDB URI with no credentials or options')
  }
  parsed.searchParams.set('directConnection', 'true')
  return parsed.toString()
}
