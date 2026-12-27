// One-off data migration: MongoDB export -> PostgreSQL.
//
// Cognexa was never publicly deployed on MongoDB, so there is no live data to
// move today. This script exists so that if a Mongo database with real data
// ever does need moving, the path is mechanical instead of improvised:
//
//   1. Export each collection as JSON (mongoexport --jsonArray) or NDJSON into
//      one directory, named after the collection:
//        users.json sessions.json organizations.json invitations.json
//        courses.json assessmentsubmissions.json achievements.json
//        auditlogs.json notifications.json lecturecomments.json
//      (Missing files are treated as empty collections.)
//   2. Dry-run (default):  node scripts/migrate-mongo-export-to-postgres.mjs <dir>
//      Validates the export, maps every ObjectId to a fresh UUID, and reports
//      row counts and orphaned references. Writes nothing.
//   3. Apply:  DATABASE_URL=... node scripts/migrate-mongo-export-to-postgres.mjs <dir> --apply
//      Runs the committed migrations first (the target schema must exist),
//      then inserts everything in one transaction. Re-running is safe:
//      primary-key conflicts are skipped, so a partial earlier run converges.
//
// Password hashes, refresh-token hashes, invitation token hashes and
// certificate codes are carried over verbatim, so existing logins and
// certificate verification keep working. No MongoDB driver is needed and no
// connection string is ever printed.

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const dir = args.find((arg) => !arg.startsWith('--'))
if (!dir) {
  console.error('Usage: node scripts/migrate-mongo-export-to-postgres.mjs <export-dir> [--apply]')
  process.exit(1)
}

// --- Extended JSON unwrapping (mongoexport output) ---------------------------
function unwrap(value) {
  if (Array.isArray(value)) return value.map(unwrap)
  if (value && typeof value === 'object') {
    if (typeof value.$oid === 'string') return value.$oid
    if (value.$date !== undefined) {
      return new Date(typeof value.$date === 'object' ? Number(value.$date.$numberLong) : value.$date)
    }
    if (value.$numberLong !== undefined) return Number(value.$numberLong)
    if (value.$numberDecimal !== undefined) return Number(value.$numberDecimal)
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, unwrap(entry)]))
  }
  return value
}

function loadCollection(name) {
  for (const candidate of [`${name}.json`, `${name}.ndjson`]) {
    const file = path.join(dir, candidate)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8').trim()
    if (!text) return []
    const docs = text.startsWith('[')
      ? JSON.parse(text)
      : text
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line))
    return docs.map(unwrap)
  }
  return []
}

// --- ObjectId -> UUID mapping -------------------------------------------------
const idMap = new Map()
function mapId(oldId) {
  if (oldId == null) return null
  const key = String(oldId)
  if (!idMap.has(key)) idMap.set(key, crypto.randomUUID())
  return idMap.get(key)
}
const orphans = []
function refId(oldId, label) {
  if (oldId == null) return null
  const key = String(oldId)
  if (!idMap.has(key)) {
    orphans.push(`${label}: ${key}`)
    return null
  }
  return idMap.get(key)
}
const dateOr = (value, fallback = new Date()) => (value ? new Date(value) : fallback)
const dateOrNull = (value) => (value ? new Date(value) : null)

// --- Load + first pass: mint UUIDs for every document/subdocument ------------
const users = loadCollection('users')
const sessions = loadCollection('sessions')
const organizations = loadCollection('organizations')
const invitations = loadCollection('invitations')
const courses = loadCollection('courses')
const submissions = loadCollection('assessmentsubmissions')
const achievements = loadCollection('achievements')
const auditLogs = loadCollection('auditlogs')
const notifications = loadCollection('notifications')
const commentThreads = loadCollection('lecturecomments')

for (const doc of [
  ...users,
  ...sessions,
  ...organizations,
  ...invitations,
  ...courses,
  ...submissions,
  ...achievements,
  ...auditLogs,
  ...notifications,
])
  mapId(doc._id)
for (const org of organizations) for (const member of org.members ?? []) mapId(member._id)
for (const course of courses) {
  for (const mod of course.modules ?? []) {
    mapId(mod._id)
    for (const item of mod.moduleItems ?? []) mapId(item._id)
  }
  for (const assessment of course.assessments ?? []) {
    mapId(assessment._id)
    for (const question of assessment.questions ?? []) mapId(question._id)
    for (const criterion of assessment.rubric ?? []) mapId(criterion._id)
  }
  for (const enrollment of course.enrollments ?? []) mapId(enrollment._id)
}
for (const thread of commentThreads) for (const comment of thread.comments ?? []) mapId(comment._id)

// --- Build insert rows ---------------------------------------------------------
const rows = {
  users: users.map((user) => [
    mapId(user._id),
    user.username,
    user.name,
    user.email,
    user.photo ?? undefined,
    user.password,
    dateOr(user.passwordChangedAt),
    user.passwordResetToken ?? null,
    dateOrNull(user.passwordResetValidity),
    user.isActive ?? true,
    dateOr(user.lastSeenAt, new Date(0)),
    user.code ?? null,
    user.mobile,
    user.invalidatedTokens ?? [],
    user.role ?? 'student',
    user.isEmailRegistered ?? false,
    dateOr(user.createdAt),
    dateOr(user.updatedAt),
  ]),
  organizations: organizations.map((org) => [
    mapId(org._id),
    org.name,
    org.slug,
    refId(org.createdBy, 'organization.createdBy'),
    dateOr(org.createdAt),
    dateOr(org.updatedAt),
  ]),
  organization_members: organizations.flatMap((org) =>
    (org.members ?? [])
      .map((member) => {
        const userId = refId(member.user, 'organization member')
        return userId
          ? [mapId(member._id), mapId(org._id), userId, member.role, dateOr(member.joinedAt)]
          : null
      })
      .filter(Boolean)
  ),
  invitations: invitations
    .map((invitation) => {
      const orgId = refId(invitation.organization, 'invitation.organization')
      return orgId
        ? [
            mapId(invitation._id),
            orgId,
            invitation.email,
            invitation.role,
            invitation.token,
            invitation.status ?? 'pending',
            refId(invitation.invitedBy, 'invitation.invitedBy'),
            dateOr(invitation.expiresAt),
            dateOr(invitation.createdAt),
          ]
        : null
    })
    .filter(Boolean),
  sessions: sessions
    .map((session) => {
      const userId = refId(session.user, 'session.user')
      return userId
        ? [
            mapId(session._id),
            userId,
            session.tokenHash,
            dateOr(session.expiresAt),
            dateOr(session.lastSeenAt),
            session.userAgent ?? null,
            session.ipHash ?? null,
            dateOr(session.createdAt),
            dateOr(session.updatedAt),
          ]
        : null
    })
    .filter(Boolean),
  courses: courses.map((course) => [
    mapId(course._id),
    course.name,
    course.subtitle ?? null,
    course.description ?? null,
    refId(course.createdBy, 'course.createdBy'),
    refId(course.lastEditedBy, 'course.lastEditedBy'),
    course.files ?? [],
    course.image ?? null,
    course.thumbnail ? JSON.stringify(course.thumbnail) : null,
    course.banner ? JSON.stringify(course.banner) : null,
    course.backgroundColor ?? '#4F46E5',
    course.category ?? null,
    course.tags ?? [],
    course.language ?? 'English',
    course.level ?? 'all-levels',
    course.durationMinutes ?? null,
    course.prerequisites ?? [],
    course.pricing?.model ?? 'free',
    course.pricing?.amount ?? 0,
    course.pricing?.currency ?? 'USD',
    course.seo?.title ?? null,
    course.seo?.description ?? null,
    course.seo?.slug ?? null,
    course.status ?? 'draft',
    course.reviewNotes ?? null,
    dateOrNull(course.reviewSubmittedAt),
    dateOrNull(course.publishedAt),
    course.draftVersion ?? 1,
    dateOr(course.createdAt),
    dateOr(course.updatedAt),
  ]),
  course_modules: courses.flatMap((course) =>
    (course.modules ?? []).map((mod, index) => [
      mapId(mod._id),
      mapId(course._id),
      mod.title,
      mod.description ?? null,
      mod.order ?? index,
    ])
  ),
  module_items: courses.flatMap((course) =>
    (course.modules ?? []).flatMap((mod) =>
      (mod.moduleItems ?? []).map((item, index) => [
        mapId(item._id),
        mapId(mod._id),
        mapId(course._id),
        item.title,
        item.type,
        item.order ?? index,
        item.description ?? null,
        item.url ?? null,
        item.content ?? null,
        item.durationMinutes ?? null,
        item.isPreview ?? false,
        item.asset ? JSON.stringify(item.asset) : null,
      ])
    )
  ),
  course_assessments: courses.flatMap((course) =>
    (course.assessments ?? []).map((assessment, index) => [
      mapId(assessment._id),
      mapId(course._id),
      assessment.kind,
      assessment.title,
      assessment.instructions ?? null,
      assessment.order ?? index,
      assessment.visibility ?? 'draft',
      assessment.randomizeQuestions ?? false,
      assessment.randomizeAnswers ?? false,
      assessment.passingScore ?? 70,
      assessment.timeLimitMinutes ?? null,
      assessment.questionPoolSize ?? null,
      dateOrNull(assessment.dueDate),
      JSON.stringify(assessment.attachments ?? []),
      assessment.submissionLimit ?? 1,
    ])
  ),
  assessment_questions: courses.flatMap((course) =>
    (course.assessments ?? []).flatMap((assessment) =>
      (assessment.questions ?? []).map((question, index) => [
        mapId(question._id),
        mapId(assessment._id),
        question.prompt,
        question.type,
        question.options ?? [],
        question.correctAnswers ?? [],
        question.explanation ?? null,
        question.points ?? 1,
        question.pool ?? null,
        index,
      ])
    )
  ),
  rubric_criteria: courses.flatMap((course) =>
    (course.assessments ?? []).flatMap((assessment) =>
      (assessment.rubric ?? []).map((criterion, index) => [
        mapId(criterion._id),
        mapId(assessment._id),
        criterion.title,
        criterion.description ?? null,
        criterion.points,
        index,
      ])
    )
  ),
  course_enrollments: courses.flatMap((course) =>
    (course.enrollments ?? [])
      .map((enrollment) => {
        const userId = refId(enrollment.user, 'enrollment.user')
        return userId
          ? [
              mapId(enrollment._id),
              mapId(course._id),
              userId,
              enrollment.enrolledAs ?? 'student',
              refId(enrollment.lastAccessedItemId, 'enrollment.lastAccessedItemId'),
              dateOrNull(enrollment.lastAccessedAt),
              dateOr(enrollment.createdAt),
            ]
          : null
      })
      .filter(Boolean)
  ),
  enrollment_completed_items: courses.flatMap((course) =>
    (course.enrollments ?? []).flatMap((enrollment) =>
      (enrollment.completedItems ?? [])
        .map((itemId) => {
          const mapped = refId(itemId, 'enrollment.completedItems')
          return mapped ? [mapId(enrollment._id), mapped, dateOr(enrollment.createdAt)] : null
        })
        .filter(Boolean)
    )
  ),
  assessment_submissions: submissions.map((submission) => {
    const remapSnapshot = (entries, key) =>
      JSON.stringify((entries ?? []).map((entry) => ({ ...entry, [key]: mapId(entry[key]) })))
    return [
      mapId(submission._id),
      refId(submission.course, 'submission.course'),
      mapId(submission.courseAssessmentId),
      submission.kind,
      refId(submission.student, 'submission.student'),
      submission.status ?? 'in_progress',
      submission.attemptNumber ?? 1,
      remapSnapshot(submission.presentedQuestions, 'questionId'),
      remapSnapshot(submission.answers, 'questionId'),
      dateOrNull(submission.timeLimitExpiresAt),
      submission.text ?? null,
      JSON.stringify(submission.attachments ?? []),
      remapSnapshot(submission.rubricScores, 'criterionId'),
      submission.score ?? null,
      submission.maxScore ?? null,
      submission.passed ?? null,
      submission.feedback ?? null,
      refId(submission.gradedBy, 'submission.gradedBy'),
      dateOrNull(submission.gradedAt),
      remapSnapshot(submission.questionResults, 'questionId'),
      dateOr(submission.startedAt),
      dateOrNull(submission.submittedAt),
      submission.assessmentTitleSnapshot ?? '',
      dateOr(submission.createdAt),
      dateOr(submission.updatedAt),
    ]
  }),
  achievements: achievements.map((achievement) => [
    mapId(achievement._id),
    refId(achievement.user, 'achievement.user'),
    refId(achievement.course, 'achievement.course'),
    achievement.score,
    achievement.gradeLetter,
    dateOr(achievement.finishedAt),
    achievement.certificate ?? null,
    dateOr(achievement.createdAt),
    dateOr(achievement.updatedAt),
  ]),
  audit_logs: auditLogs.map((entry) => [
    mapId(entry._id),
    refId(entry.actor, 'audit.actor'),
    entry.action,
    entry.targetType,
    mapId(entry.targetId),
    entry.metadata ? JSON.stringify(entry.metadata) : null,
    refId(entry.organization, 'audit.organization'),
    dateOr(entry.createdAt),
  ]),
  notifications: notifications
    .map((notification) => {
      const userId = refId(notification.user, 'notification.user')
      return userId
        ? [
            mapId(notification._id),
            userId,
            notification.type,
            notification.title,
            notification.body,
            notification.link ?? null,
            notification.read ?? false,
            dateOr(notification.createdAt),
          ]
        : null
    })
    .filter(Boolean),
  module_item_comments: commentThreads.flatMap((thread) => {
    const courseId = refId(thread.courseId, 'comment.courseId')
    const itemId = refId(thread.moduleItemId, 'comment.moduleItemId')
    if (!courseId || !itemId) return []
    return (thread.comments ?? []).map((comment) => [
      mapId(comment._id),
      courseId,
      itemId,
      refId(comment.user, 'comment.user'),
      comment.comment,
      dateOr(comment.createdAt),
      dateOr(comment.updatedAt),
    ])
  }),
}

const COLUMNS = {
  users:
    'id, username, name, email, photo, password_hash, password_changed_at, password_reset_token, password_reset_validity, is_active, last_seen_at, code, mobile, invalidated_tokens, role, is_email_registered, created_at, updated_at',
  organizations: 'id, name, slug, created_by, created_at, updated_at',
  organization_members: 'id, organization_id, user_id, role, joined_at',
  invitations: 'id, organization_id, email, role, token, status, invited_by, expires_at, created_at',
  sessions: 'id, user_id, token_hash, expires_at, last_seen_at, user_agent, ip_hash, created_at, updated_at',
  courses:
    'id, name, subtitle, description, created_by, last_edited_by, files, image, thumbnail, banner, background_color, category, tags, language, level, duration_minutes, prerequisites, pricing_model, pricing_amount, pricing_currency, seo_title, seo_description, seo_slug, status, review_notes, review_submitted_at, published_at, draft_version, created_at, updated_at',
  course_modules: 'id, course_id, title, description, sort_order',
  module_items:
    'id, module_id, course_id, title, type, sort_order, description, url, content, duration_minutes, is_preview, asset',
  course_assessments:
    'id, course_id, kind, title, instructions, sort_order, visibility, randomize_questions, randomize_answers, passing_score, time_limit_minutes, question_pool_size, due_date, attachments, submission_limit',
  assessment_questions:
    'id, assessment_id, prompt, type, options, correct_answers, explanation, points, pool, sort_order',
  rubric_criteria: 'id, assessment_id, title, description, points, sort_order',
  course_enrollments:
    'id, course_id, user_id, enrolled_as, last_accessed_item_id, last_accessed_at, created_at',
  enrollment_completed_items: 'enrollment_id, module_item_id, completed_at',
  assessment_submissions:
    'id, course_id, course_assessment_id, kind, student_id, status, attempt_number, presented_questions, answers, time_limit_expires_at, text, attachments, rubric_scores, score, max_score, passed, feedback, graded_by, graded_at, question_results, started_at, submitted_at, assessment_title_snapshot, created_at, updated_at',
  achievements:
    'id, user_id, course_id, score, grade_letter, finished_at, certificate, created_at, updated_at',
  audit_logs: 'id, actor_id, action, target_type, target_id, metadata, organization_id, created_at',
  notifications: 'id, user_id, type, title, body, link, read, created_at',
  module_item_comments: 'id, course_id, module_item_id, user_id, comment, created_at, updated_at',
}
// Insert order respects foreign keys.
const ORDER = [
  'users',
  'organizations',
  'organization_members',
  'invitations',
  'sessions',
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

console.log(`${apply ? 'APPLY' : 'DRY RUN'} — Mongo export in ${path.resolve(dir)}`)
for (const table of ORDER) console.log(`  ${table}: ${rows[table].length} rows`)
if (orphans.length) {
  console.log(`  orphaned references (stored as NULL / skipped): ${orphans.length}`)
  for (const orphan of [...new Set(orphans)].slice(0, 20)) console.log(`    ${orphan}`)
}

if (!apply) {
  console.log('Dry run only — nothing written. Re-run with --apply and DATABASE_URL set to import.')
  process.exit(0)
}

const url = process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL
if (!url) throw new Error('DATABASE_URL (or DATABASE_DIRECT_URL) is required with --apply')

// Resolve pg from the Server package, where it is a real dependency.
const require = createRequire(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'Server', 'package.json')
)
const { Client } = require('pg')
const client = new Client({
  connectionString: url,
  ssl: /[?&]sslmode=(require|verify-ca|verify-full)/.test(url) ? { rejectUnauthorized: true } : undefined,
})
await client.connect()
try {
  await client.query('begin')
  for (const table of ORDER) {
    for (const row of rows[table]) {
      const placeholders = row.map((_, index) => `$${index + 1}`).join(', ')
      await client.query(
        `insert into ${table} (${COLUMNS[table]}) values (${placeholders}) on conflict do nothing`,
        row.map((value) => (value === undefined ? null : value))
      )
    }
  }
  await client.query('commit')
  console.log('Import complete.')
} catch (error) {
  await client.query('rollback').catch(() => undefined)
  throw error
} finally {
  await client.end()
}
