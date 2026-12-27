# ADR 0002: PostgreSQL on Neon with Drizzle ORM

Status: accepted
Date: 2026-12-27

## Context

Cognexa's data is deeply relational: organizations with members, courses with
modules, lessons, assessments, questions, rubric criteria and enrollments,
submissions, achievements, audit logs, and notifications. On MongoDB those
relationships lived as embedded subdocuments and duplicated reference arrays
(user enrollments/organizations mirrored course enrollments/members), and
atomicity depended on single-document conditional updates. The owner chose to
move to PostgreSQL on Neon's free tier before any public deployment, while
there is still no live data to put at risk.

## Decision

- PostgreSQL is the system of record. Hosted environments use Neon: the
  pooled connection string (`DATABASE_URL`) for app traffic, the direct
  string (`DATABASE_DIRECT_URL`) for migrations, `sslmode=require` enforced
  in staging/production. Local development uses any local Postgres or the
  Compose service.
- Drizzle ORM + `pg` is the query layer: TypeScript-first, SQL-close, small
  runtime, and migrations are plain reviewed SQL committed under
  `Server/drizzle/`, applied by a checksummed runner with one transaction
  per file and an advisory lock.
- Embedded subdocuments became tables with foreign keys (18 tables, UUID
  primary keys). JSONB is used only for genuinely document-shaped values:
  uploaded-asset descriptors, frozen submission snapshots, and audit
  metadata — never queried by inner field.
- API response shapes and field names are unchanged (`id` and `_id` both
  carry the UUID), so the frontend needed no contract change.
- Tests run against disposable PostgreSQL: embedded PGlite locally, a real
  Postgres service container in CI, both migrated from empty through the
  committed SQL on every run.

## Consequences

- Invariants that MongoDB could not enforce are now database-enforced:
  one in-progress attempt per learner/assessment (partial unique index),
  one certificate per learner/course, enrollment and membership uniqueness,
  and cascade/set-null delete semantics that keep certificates and audit
  history verifiable after account deletion.
- Session rotation, enrollment, workspace autosave (optimistic
  `draftVersion`), and certificate issuance are real transactions or
  single-statement compare-and-swap updates.
- A one-off export/import script
  (`scripts/migrate-mongo-export-to-postgres.mjs`, dry-run by default)
  covers moving any pre-existing Mongo data; none exists in production.
- The legacy JavaScript API under `Server/` outside `Server/src/` and the
  quarantined dead Mongoose models were deleted with the migration. The
  frozen `Client/` frontend remains a reference only.
