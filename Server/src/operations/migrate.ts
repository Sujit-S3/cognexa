import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Pool, PoolClient } from 'pg'
import { logger } from '../config/logger'

// Committed SQL migrations (generated from src/db/schema.ts with drizzle-kit, reviewed by
// hand, applied here). The runner is deliberately boring: a schema_migrations ledger with a
// checksum per file, one transaction per migration, and an advisory lock so two replicas
// racing at deploy time cannot apply the same file twice. It runs against
// DATABASE_DIRECT_URL when set — Neon's pooled endpoint is for the app, migrations want the
// direct endpoint — and falls back to DATABASE_URL locally and in CI.

export interface MigrationFile {
  id: string
  sql: string
  checksum: string
}

export interface SqlExecutor {
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>
}

export function migrationsDir(): string {
  // Works from src/operations (tsx) and dist/operations (built image) alike:
  // both sit two levels below the Server package root that holds drizzle/.
  return process.env.COGNEXA_MIGRATIONS_DIR ?? path.resolve(__dirname, '..', '..', 'drizzle')
}

export function loadMigrations(dir = migrationsDir()): MigrationFile[] {
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()

  const migrations = files.map((file) => {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8')
    return {
      id: file.replace(/\.sql$/, ''),
      sql,
      checksum: crypto.createHash('sha256').update(sql).digest('hex'),
    }
  })

  const ids = new Set<string>()
  for (const migration of migrations) {
    if (!/^\d{4}_[a-z0-9_]+$/.test(migration.id)) {
      throw new Error(`Invalid migration id: ${migration.id}`)
    }
    if (ids.has(migration.id)) throw new Error(`Duplicate migration id: ${migration.id}`)
    ids.add(migration.id)
  }
  return migrations
}

async function ensureLedger(executor: SqlExecutor): Promise<void> {
  await executor.query(
    `create table if not exists schema_migrations (
       id text primary key,
       checksum text not null,
       applied_at timestamptz not null default now()
     )`
  )
}

async function appliedMigrations(executor: SqlExecutor): Promise<Map<string, { checksum: string }>> {
  await ensureLedger(executor)
  const result = await executor.query('select id, checksum from schema_migrations')
  return new Map(result.rows.map((row) => [String(row.id), { checksum: String(row.checksum) }]))
}

export async function migrationStatus(
  executor: SqlExecutor,
  migrations = loadMigrations()
): Promise<Array<{ id: string; state: 'applied' | 'pending' | 'checksum-mismatch' }>> {
  const applied = await appliedMigrations(executor)
  return migrations.map((migration) => {
    const record = applied.get(migration.id)
    return {
      id: migration.id,
      state: record
        ? record.checksum === migration.checksum
          ? ('applied' as const)
          : ('checksum-mismatch' as const)
        : ('pending' as const),
    }
  })
}

export async function applyMigrations(
  executor: SqlExecutor,
  migrations = loadMigrations()
): Promise<string[]> {
  const applied = await appliedMigrations(executor)
  const appliedNow: string[] = []

  for (const migration of migrations) {
    const existing = applied.get(migration.id)
    if (existing) {
      if (existing.checksum !== migration.checksum) {
        throw new Error(`Applied migration ${migration.id} was modified after release`)
      }
      continue
    }

    logger.info({ migration: migration.id }, 'Applying database migration')
    await executor.query('begin')
    try {
      await executor.query(`select pg_advisory_xact_lock(hashtext('cognexa_migrations'))`)
      // Re-check inside the lock: a concurrent replica may have applied it while we waited.
      const recheck = await executor.query('select checksum from schema_migrations where id = $1', [
        migration.id,
      ])
      if (recheck.rows.length === 0) {
        // drizzle-kit separates statements with this marker; the whole file still runs as
        // one multi-statement query inside the transaction above.
        await executor.query(migration.sql.replaceAll('--> statement-breakpoint', ''))
        await executor.query('insert into schema_migrations (id, checksum) values ($1, $2)', [
          migration.id,
          migration.checksum,
        ])
        appliedNow.push(migration.id)
      } else if (String(recheck.rows[0]?.checksum) !== migration.checksum) {
        throw new Error(`Applied migration ${migration.id} was modified after release`)
      }
      await executor.query('commit')
    } catch (error) {
      await executor.query('rollback').catch(() => undefined)
      throw error
    }
  }

  return appliedNow
}

async function withClient<T>(pool: Pool, run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    return await run(client as unknown as SqlExecutor & PoolClient)
  } finally {
    client.release()
  }
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'status'
  const migrations = loadMigrations()

  if (command === 'validate') {
    logger.info({ count: migrations.length }, 'Migration definitions are valid')
    return
  }
  if (!['up', 'down', 'status'].includes(command)) {
    throw new Error(`Unknown migration command: ${command}`)
  }

  // Imported lazily so tests can use applyMigrations() without full app env validation.
  const [{ createPool }, { env }] = await Promise.all([import('../db/client'), import('../config/env')])
  const pool = createPool(env.DATABASE_DIRECT_URL ?? env.DATABASE_URL, 1)
  try {
    if (command === 'up') {
      const appliedNow = await withClient(pool, (client) => applyMigrations(client, migrations))
      logger.info({ applied: appliedNow }, 'Database migrations are up to date')
    } else if (command === 'status') {
      const status = await withClient(pool, (client) => migrationStatus(client, migrations))
      for (const entry of status) logger.info(entry, 'Migration status')
    } else {
      // No destructive down-migrations are committed. Schema changes ship additive-first;
      // rolling back means rolling back the application image, not dropping data.
      throw new Error(
        'Migrations are intentionally additive and have no destructive rollback; roll back the application image instead'
      )
    }
  } finally {
    await pool.end()
  }
}

if (require.main === module) {
  void main().catch((error) => {
    logger.fatal({ error }, 'Migration command failed')
    process.exitCode = 1
  })
}
