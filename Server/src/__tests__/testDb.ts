import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { inject } from 'vitest'
import { setDatabaseForTests, type Db } from '../db/client'
import { schema } from '../db/schema'
import { applyMigrations, type SqlExecutor } from '../operations/migrate'

// Each test file gets its own disposable Postgres, migrated from empty through the same
// committed SQL the hosted image runs — so the suite proves the migration path on every
// run, not just the queries. CI points COGNEXA_TEST_DATABASE_URL at a real Postgres
// service container and each file gets a private schema inside it; locally an embedded
// PGlite instance stands in, no install required.

let fixtureSchema: string | undefined
let adminPool: Pool | undefined
let closeFixture: (() => Promise<void>) | undefined
let truncateFixture: (() => Promise<void>) | undefined

const APP_TABLES = [
  'users',
  'sessions',
  'organizations',
  'organization_members',
  'invitations',
  'courses',
  'course_modules',
  'module_items',
  'course_assessments',
  'assessment_questions',
  'rubric_criteria',
  'course_enrollments',
  'enrollment_completed_items',
  'assessment_submissions',
  'achievements',
  'audit_logs',
  'notifications',
  'module_item_comments',
]

async function truncateAll(executor: SqlExecutor): Promise<void> {
  await executor.query(
    `truncate table ${APP_TABLES.map((table) => `"${table}"`).join(', ')} restart identity cascade`
  )
}

export async function connectTestDb(): Promise<void> {
  if (closeFixture) throw new Error('Expected a fresh Cognexa test fixture')
  const postgresUrl = inject('postgresUrl')

  if (postgresUrl) {
    fixtureSchema = `cognexa_test_${randomUUID().replaceAll('-', '')}`
    adminPool = new Pool({ connectionString: postgresUrl, max: 1 })
    await adminPool.query(`create schema "${fixtureSchema}"`)

    const pool = new Pool({
      connectionString: postgresUrl,
      max: 5,
      options: `-c search_path=${fixtureSchema}`,
    })
    const client = await pool.connect()
    try {
      await applyMigrations(client as unknown as SqlExecutor)
    } finally {
      client.release()
    }
    setDatabaseForTests(drizzle(pool, { schema }), async () => pool.end())
    truncateFixture = async () => {
      const truncateClient = await pool.connect()
      try {
        await truncateAll(truncateClient as unknown as SqlExecutor)
      } finally {
        truncateClient.release()
      }
    }
    closeFixture = async () => {
      await pool.end()
      // Cleanup may only drop the exact schema this fixture created.
      if (fixtureSchema && /^cognexa_test_[0-9a-f]{32}$/.test(fixtureSchema)) {
        await adminPool?.query(`drop schema "${fixtureSchema}" cascade`)
      }
      await adminPool?.end()
      adminPool = undefined
      fixtureSchema = undefined
    }
    return
  }

  const { PGlite } = await import('@electric-sql/pglite')
  const { drizzle: drizzlePglite } = await import('drizzle-orm/pglite')
  const pglite = new PGlite()
  await pglite.waitReady
  const executor: SqlExecutor = {
    query: async (text, params) => {
      if (params && params.length > 0) {
        const result = await pglite.query(text, params as unknown[])
        return { rows: result.rows as Array<Record<string, unknown>> }
      }
      // exec() runs multi-statement SQL (the migration files); query() would
      // reject it as a prepared statement with multiple commands.
      const results = await pglite.exec(text)
      const last = results[results.length - 1]
      return { rows: (last?.rows ?? []) as Array<Record<string, unknown>> }
    },
  }
  await applyMigrations(executor)
  setDatabaseForTests(drizzlePglite(pglite, { schema }) as unknown as Db, async () => {
    await pglite.close()
  })
  truncateFixture = () => truncateAll(executor)
  closeFixture = async () => {
    await pglite.close()
  }
}

export async function clearTestDb(): Promise<void> {
  if (!truncateFixture) throw new Error('Refusing to clear outside a Cognexa test fixture')
  await truncateFixture()
}

export async function disconnectTestDb(): Promise<void> {
  try {
    await closeFixture?.()
  } finally {
    closeFixture = undefined
    truncateFixture = undefined
  }
}
