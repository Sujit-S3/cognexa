import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { inject } from 'vitest'

let fixtureDbName: string | undefined
let fixturePort: number | undefined

// Each test file gets its own randomly named database on the shared disposable mongod.
export async function connectTestDb(): Promise<void> {
  if (mongoose.connection.readyState !== 0) {
    throw new Error('Expected a disconnected MongoDB test worker')
  }
  const uri = inject('mongoUri')
  fixtureDbName = `cognexa-test-${randomUUID()}`
  fixturePort = Number(new URL(uri).port)
  await mongoose.connect(uri, { dbName: fixtureDbName })
  assertTestConnection()
}

// Cleanup may only touch the exact logical fixture database created by this worker.
function assertTestConnection(): void {
  if (
    mongoose.connection.readyState !== 1 ||
    !fixtureDbName ||
    mongoose.connection.name !== fixtureDbName ||
    mongoose.connection.host !== '127.0.0.1' ||
    mongoose.connection.port !== fixturePort
  ) {
    throw new Error('Refusing to modify a database outside the current Cognexa test fixture')
  }
}

export async function disconnectTestDb(): Promise<void> {
  try {
    if (mongoose.connection.readyState === 1) {
      assertTestConnection()
      await mongoose.connection.dropDatabase()
    }
  } finally {
    await mongoose.disconnect()
  }
}

export async function clearTestDb(): Promise<void> {
  assertTestConnection()
  await Promise.all(
    Object.values(mongoose.connection.collections).map((collection) => collection.deleteMany({}))
  )
}
