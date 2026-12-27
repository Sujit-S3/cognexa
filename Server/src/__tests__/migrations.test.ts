import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { applyMigrations, loadMigrations, migrationStatus, type SqlExecutor } from '../operations/migrate'

// Proves the committed SQL builds the whole schema from an empty database and
// that re-running it is a no-op — the same path the hosted image takes on
// first boot against a fresh Neon project.
describe('database migrations from empty', () => {
  let pglite: PGlite
  let executor: SqlExecutor

  beforeAll(async () => {
    const { PGlite: PGliteImpl } = await import('@electric-sql/pglite')
    pglite = new PGliteImpl()
    await pglite.waitReady
    executor = {
      query: async (text, params) => {
        if (params && params.length > 0) {
          const result = await pglite.query(text, params as unknown[])
          return { rows: result.rows as Array<Record<string, unknown>> }
        }
        const results = await pglite.exec(text)
        const last = results[results.length - 1]
        return { rows: (last?.rows ?? []) as Array<Record<string, unknown>> }
      },
    }
  })

  afterAll(async () => {
    await pglite.close()
  })

  it('applies every committed migration to an empty database', async () => {
    const migrations = loadMigrations()
    expect(migrations.length).toBeGreaterThan(0)

    const applied = await applyMigrations(executor, migrations)
    expect(applied).toEqual(migrations.map((migration) => migration.id))

    const tables = await executor.query(
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
    )
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      'achievements',
      'assessment_questions',
      'assessment_submissions',
      'audit_logs',
      'course_assessments',
      'course_enrollments',
      'course_modules',
      'courses',
      'enrollment_completed_items',
      'invitations',
      'module_item_comments',
      'module_items',
      'notifications',
      'organization_members',
      'organizations',
      'rubric_criteria',
      'schema_migrations',
      'sessions',
      'users',
    ])
  })

  it('creates the partial unique indexes the invariants rely on', async () => {
    const indexes = await executor.query(
      `select indexname, indexdef from pg_indexes where schemaname = 'public'`
    )
    const byName = new Map(indexes.rows.map((row) => [String(row.indexname), String(row.indexdef)]))
    expect(byName.get('assessment_submissions_one_in_progress_unique')).toContain(
      "WHERE (status = 'in_progress'::text)"
    )
    expect(byName.get('achievements_course_user_unique')).toContain('WHERE')
    expect(byName.get('course_enrollments_course_user_unique')).toBeDefined()
    expect(byName.get('sessions_token_hash_unique')).toBeDefined()
  })

  it('is idempotent: a second run applies nothing and status reports applied', async () => {
    expect(await applyMigrations(executor)).toEqual([])
    const status = await migrationStatus(executor)
    expect(status.every((entry) => entry.state === 'applied')).toBe(true)
  })
})
