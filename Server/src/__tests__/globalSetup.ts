import type { TestProject } from 'vitest/node'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { localTestMongoUri } from './testDbSafety'

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string
  }
}

// CI supplies a disposable, loopback-only replica set. Local development retains a single
// shared MongoMemoryServer process; neither path may resolve to an external database.
export default async function setup(project: TestProject) {
  const explicitUri = process.env.COGNEXA_TEST_MONGO_URI
  if (explicitUri) {
    project.provide('mongoUri', localTestMongoUri(explicitUri))
    return
  }

  if (process.env.CI) {
    throw new Error('CI must provide its disposable COGNEXA_TEST_MONGO_URI')
  }

  const mongod = await MongoMemoryServer.create()
  try {
    project.provide('mongoUri', localTestMongoUri(mongod.getUri(), false))
  } catch (error) {
    await mongod.stop()
    throw error
  }
  return async () => {
    await mongod.stop()
  }
}
