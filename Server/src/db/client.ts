import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { Pool } from 'pg'
import { env } from '../config/env'
import { logger } from '../config/logger'
import { schema } from './schema'

export type Db = NodePgDatabase<typeof schema>
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
export type Executor = Db | Tx

let pool: Pool | undefined
let db: Db | undefined
let injectedClose: (() => Promise<void>) | undefined

function sslConfig(connectionString: string): { rejectUnauthorized: boolean } | undefined {
  // Neon (and every hosted Postgres worth using) requires TLS. Local Docker /
  // CI Postgres has no TLS, so only enable it when the URL asks for it.
  return /[?&]sslmode=(require|verify-ca|verify-full)/.test(connectionString)
    ? { rejectUnauthorized: true }
    : undefined
}

export function createPool(connectionString: string, max = env.DATABASE_POOL_MAX): Pool {
  return new Pool({
    connectionString,
    max,
    ssl: sslConfig(connectionString),
    // Neon pooled endpoints multiplex many app connections onto few server
    // connections; a modest pool + idle timeout keeps free-tier compute able
    // to scale to zero between bursts.
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  })
}

export function getDb(): Db {
  if (!db) {
    pool = createPool(env.DATABASE_URL)
    db = drizzle(pool, { schema })
  }
  return db
}

export async function connectDatabase(): Promise<void> {
  const database = getDb()
  await database.execute(sql`select 1`)
  logger.info('Connected to PostgreSQL')
}

export async function disconnectDatabase(): Promise<void> {
  if (injectedClose) {
    await injectedClose()
    injectedClose = undefined
    db = undefined
    return
  }
  if (pool) {
    await pool.end()
    pool = undefined
    db = undefined
  }
}

// Test-only seam: integration tests inject a disposable Postgres (embedded
// PGlite locally, a real server in CI) instead of the configured DATABASE_URL.
export function setDatabaseForTests(database: Db, close: () => Promise<void>): void {
  db = database
  injectedClose = close
}

export async function pingDatabase(): Promise<boolean> {
  try {
    await Promise.race([
      getDb().execute(sql`select 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error('database ping timeout')), 2_000)),
    ])
    return true
  } catch {
    return false
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

interface PgErrorLike {
  code?: string
  cause?: unknown
}

function pgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const candidate = error as PgErrorLike
  if (typeof candidate.code === 'string') return candidate.code
  return pgErrorCode(candidate.cause)
}

export function isDuplicateKeyError(error: unknown): boolean {
  return pgErrorCode(error) === '23505'
}

export function isForeignKeyError(error: unknown): boolean {
  return pgErrorCode(error) === '23503'
}
