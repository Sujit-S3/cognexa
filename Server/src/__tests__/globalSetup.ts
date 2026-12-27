import type { TestProject } from 'vitest/node'
import { localTestPostgresUrl } from './testDbSafety'

declare module 'vitest' {
  export interface ProvidedContext {
    postgresUrl: string | null
  }
}

// CI supplies a disposable, loopback-only Postgres service container. Locally, each test
// file runs against an embedded PGlite instance instead (see testDb.ts), so no local
// Postgres install is needed; neither path may resolve to an external database.
export default async function setup(project: TestProject) {
  const explicitUrl = process.env.COGNEXA_TEST_DATABASE_URL
  if (explicitUrl) {
    project.provide('postgresUrl', localTestPostgresUrl(explicitUrl))
    return
  }

  if (process.env.CI) {
    throw new Error('CI must provide its disposable COGNEXA_TEST_DATABASE_URL')
  }

  project.provide('postgresUrl', null)
}
