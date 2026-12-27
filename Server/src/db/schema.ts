import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

// Relational schema for Cognexa on PostgreSQL (Neon in production, any Postgres
// locally). Embedded Mongo subdocuments became real tables with foreign keys;
// JSONB is kept only for genuinely document-shaped value objects that are never
// queried by inner field: uploaded-asset descriptors, frozen attempt snapshots
// (presented questions / answers / rubric scores / question results), and audit
// metadata.

export type UserRole = 'admin' | 'student' | 'instructor'
export type OrganizationMemberRole = 'owner' | 'admin' | 'member'
export type InvitationStatus = 'pending' | 'accepted' | 'expired' | 'revoked'
export type CourseStatus = 'draft' | 'review' | 'published' | 'archived'
export type CourseLevel = 'beginner' | 'intermediate' | 'advanced' | 'all-levels'
export type ModuleItemType =
  'video' | 'pdf' | 'markdown' | 'rich_text' | 'external_url' | 'youtube' | 'live_session' | 'file'
export type BuilderQuestionType = 'mcq' | 'multiple_select' | 'true_false' | 'fill_blank'
export type EnrollmentRole = 'student' | 'instructor' | 'admin'
export type SubmissionStatus = 'in_progress' | 'submitted' | 'graded'
export type SubmissionKind = 'quiz' | 'assignment'
export type NotificationType = 'quiz_graded' | 'assignment_graded' | 'certificate_issued'

export interface UploadedAsset {
  url: string
  publicId?: string
  resourceType?: 'image' | 'video' | 'raw'
  format?: string
  bytes?: number
  originalName?: string
  thumbnailUrl?: string
}

const id = () => uuid('id').primaryKey().defaultRandom()
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()

export const users = pgTable(
  'users',
  {
    id: id(),
    username: varchar('username', { length: 120 }).notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    email: varchar('email', { length: 320 }).notNull(),
    photo: text('photo').notNull().default('https://www.w3schools.com/howto/img_avatar.png'),
    passwordHash: text('password_hash').notNull(),
    passwordChangedAt: timestamp('password_changed_at', { withTimezone: true }).notNull().defaultNow(),
    passwordResetToken: text('password_reset_token'),
    passwordResetValidity: timestamp('password_reset_validity', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true })
      .notNull()
      .default(sql`'epoch'::timestamptz`),
    code: bigint('code', { mode: 'number' }),
    mobile: varchar('mobile', { length: 32 }).notNull(),
    invalidatedTokens: text('invalidated_tokens').array().notNull().default([]),
    role: text('role').$type<UserRole>().notNull().default('student'),
    isEmailRegistered: boolean('is_email_registered').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('users_username_unique').on(table.username),
    uniqueIndex('users_email_unique').on(table.email),
    index('users_name_username_idx').on(table.name, table.username),
    index('users_password_reset_token_idx').on(table.passwordResetToken),
    check('users_role_check', sql`${table.role} in ('admin', 'student', 'instructor')`),
  ]
)

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    userAgent: varchar('user_agent', { length: 512 }),
    ipHash: text('ip_hash'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_unique').on(table.tokenHash),
    index('sessions_user_last_seen_idx').on(table.userId, table.lastSeenAt),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ]
)

export const organizations = pgTable(
  'organizations',
  {
    id: id(),
    name: varchar('name', { length: 160 }).notNull(),
    slug: varchar('slug', { length: 200 }).notNull(),
    // SET NULL (not cascade): deleting a user account must not delete their org.
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex('organizations_slug_unique').on(table.slug)]
)

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: id(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<OrganizationMemberRole>().notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('organization_members_org_user_unique').on(table.organizationId, table.userId),
    index('organization_members_user_idx').on(table.userId),
    check('organization_members_role_check', sql`${table.role} in ('owner', 'admin', 'member')`),
  ]
)

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: varchar('email', { length: 320 }).notNull(),
    role: text('role').$type<OrganizationMemberRole>().notNull(),
    // SHA-256 hash of the invitation token; the plain token only travels by email.
    token: text('token').notNull(),
    status: text('status').$type<InvitationStatus>().notNull().default('pending'),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('invitations_token_unique').on(table.token),
    index('invitations_org_status_idx').on(table.organizationId, table.status),
    index('invitations_email_status_idx').on(table.email, table.status),
    check('invitations_role_check', sql`${table.role} in ('owner', 'admin', 'member')`),
    check('invitations_status_check', sql`${table.status} in ('pending', 'accepted', 'expired', 'revoked')`),
  ]
)

export const courses = pgTable(
  'courses',
  {
    id: id(),
    name: varchar('name', { length: 160 }).notNull(),
    subtitle: varchar('subtitle', { length: 240 }),
    description: varchar('description', { length: 20_000 }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    lastEditedBy: uuid('last_edited_by').references(() => users.id, { onDelete: 'set null' }),
    files: text('files').array().notNull().default([]),
    image: text('image'),
    thumbnail: jsonb('thumbnail').$type<UploadedAsset>(),
    banner: jsonb('banner').$type<UploadedAsset>(),
    backgroundColor: varchar('background_color', { length: 32 }).notNull().default('#4F46E5'),
    category: varchar('category', { length: 120 }),
    tags: text('tags').array().notNull().default([]),
    language: varchar('language', { length: 80 }).notNull().default('English'),
    level: text('level').$type<CourseLevel>().notNull().default('all-levels'),
    durationMinutes: integer('duration_minutes'),
    prerequisites: text('prerequisites').array().notNull().default([]),
    pricingModel: text('pricing_model').$type<'free' | 'paid'>().notNull().default('free'),
    pricingAmount: numeric('pricing_amount', { mode: 'number' }).notNull().default(0),
    pricingCurrency: varchar('pricing_currency', { length: 3 }).notNull().default('USD'),
    seoTitle: varchar('seo_title', { length: 70 }),
    seoDescription: varchar('seo_description', { length: 170 }),
    seoSlug: varchar('seo_slug', { length: 120 }),
    status: text('status').$type<CourseStatus>().notNull().default('draft'),
    reviewNotes: varchar('review_notes', { length: 5_000 }),
    reviewSubmittedAt: timestamp('review_submitted_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    draftVersion: integer('draft_version').notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('courses_created_by_status_updated_idx').on(table.createdBy, table.status, table.updatedAt),
    index('courses_status_category_published_idx').on(table.status, table.category, table.publishedAt),
    uniqueIndex('courses_seo_slug_unique')
      .on(table.seoSlug)
      .where(sql`${table.seoSlug} is not null`),
    check('courses_status_check', sql`${table.status} in ('draft', 'review', 'published', 'archived')`),
    check(
      'courses_level_check',
      sql`${table.level} in ('beginner', 'intermediate', 'advanced', 'all-levels')`
    ),
    check('courses_pricing_model_check', sql`${table.pricingModel} in ('free', 'paid')`),
    check('courses_draft_version_check', sql`${table.draftVersion} >= 1`),
  ]
)

export const courseModules = pgTable(
  'course_modules',
  {
    id: id(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 160 }).notNull(),
    description: varchar('description', { length: 2_000 }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [index('course_modules_course_order_idx').on(table.courseId, table.sortOrder)]
)

export const moduleItems = pgTable(
  'module_items',
  {
    id: id(),
    moduleId: uuid('module_id')
      .notNull()
      .references(() => courseModules.id, { onDelete: 'cascade' }),
    // Denormalized course link: comment threads and progress look items up by
    // course without joining through the module every time.
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 160 }).notNull(),
    type: text('type').$type<ModuleItemType>().notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    description: varchar('description', { length: 2_000 }),
    url: varchar('url', { length: 2_048 }),
    content: varchar('content', { length: 100_000 }),
    durationMinutes: integer('duration_minutes'),
    isPreview: boolean('is_preview').notNull().default(false),
    asset: jsonb('asset').$type<UploadedAsset>(),
  },
  (table) => [
    index('module_items_module_order_idx').on(table.moduleId, table.sortOrder),
    index('module_items_course_idx').on(table.courseId),
    check(
      'module_items_type_check',
      sql`${table.type} in ('video', 'pdf', 'markdown', 'rich_text', 'external_url', 'youtube', 'live_session', 'file')`
    ),
  ]
)

export const courseAssessments = pgTable(
  'course_assessments',
  {
    id: id(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<SubmissionKind>().notNull(),
    title: varchar('title', { length: 160 }).notNull(),
    instructions: varchar('instructions', { length: 100_000 }),
    sortOrder: integer('sort_order').notNull().default(0),
    visibility: text('visibility').$type<'draft' | 'published'>().notNull().default('draft'),
    randomizeQuestions: boolean('randomize_questions').notNull().default(false),
    randomizeAnswers: boolean('randomize_answers').notNull().default(false),
    passingScore: numeric('passing_score', { mode: 'number' }).notNull().default(70),
    timeLimitMinutes: integer('time_limit_minutes'),
    questionPoolSize: integer('question_pool_size'),
    dueDate: timestamp('due_date', { withTimezone: true }),
    attachments: jsonb('attachments').$type<UploadedAsset[]>().notNull().default([]),
    submissionLimit: integer('submission_limit').notNull().default(1),
  },
  (table) => [
    index('course_assessments_course_order_idx').on(table.courseId, table.sortOrder),
    check('course_assessments_kind_check', sql`${table.kind} in ('quiz', 'assignment')`),
    check('course_assessments_visibility_check', sql`${table.visibility} in ('draft', 'published')`),
  ]
)

export const assessmentQuestions = pgTable(
  'assessment_questions',
  {
    id: id(),
    assessmentId: uuid('assessment_id')
      .notNull()
      .references(() => courseAssessments.id, { onDelete: 'cascade' }),
    prompt: varchar('prompt', { length: 10_000 }).notNull(),
    type: text('type').$type<BuilderQuestionType>().notNull(),
    options: text('options').array().notNull().default([]),
    correctAnswers: text('correct_answers').array().notNull().default([]),
    explanation: varchar('explanation', { length: 10_000 }),
    points: integer('points').notNull().default(1),
    pool: varchar('pool', { length: 120 }),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    index('assessment_questions_assessment_order_idx').on(table.assessmentId, table.sortOrder),
    check(
      'assessment_questions_type_check',
      sql`${table.type} in ('mcq', 'multiple_select', 'true_false', 'fill_blank')`
    ),
  ]
)

export const rubricCriteria = pgTable(
  'rubric_criteria',
  {
    id: id(),
    assessmentId: uuid('assessment_id')
      .notNull()
      .references(() => courseAssessments.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 160 }).notNull(),
    description: varchar('description', { length: 2_000 }),
    points: numeric('points', { mode: 'number' }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [index('rubric_criteria_assessment_order_idx').on(table.assessmentId, table.sortOrder)]
)

export const courseEnrollments = pgTable(
  'course_enrollments',
  {
    id: id(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    enrolledAs: text('enrolled_as').$type<EnrollmentRole>().notNull(),
    lastAccessedItemId: uuid('last_accessed_item_id').references(() => moduleItems.id, {
      onDelete: 'set null',
    }),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('course_enrollments_course_user_unique').on(table.courseId, table.userId),
    index('course_enrollments_user_idx').on(table.userId),
    check(
      'course_enrollments_enrolled_as_check',
      sql`${table.enrolledAs} in ('student', 'instructor', 'admin')`
    ),
  ]
)

export const enrollmentCompletedItems = pgTable(
  'enrollment_completed_items',
  {
    enrollmentId: uuid('enrollment_id')
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: 'cascade' }),
    moduleItemId: uuid('module_item_id')
      .notNull()
      .references(() => moduleItems.id, { onDelete: 'cascade' }),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.enrollmentId, table.moduleItemId] })]
)

export interface PresentedQuestion {
  questionId: string
  prompt: string
  type: BuilderQuestionType
  options: string[]
  points: number
}

export interface SubmissionAnswer {
  questionId: string
  response: string[]
}

export interface RubricScore {
  criterionId: string
  points: number
}

export interface QuestionResult {
  questionId: string
  correct: boolean
  pointsAwarded: number
  pointsPossible: number
}

export const assessmentSubmissions = pgTable(
  'assessment_submissions',
  {
    id: id(),
    // SET NULL, not cascade: a submission receipt (title snapshot, score) must
    // survive course deletion, matching the old document behaviour.
    courseId: uuid('course_id').references(() => courses.id, { onDelete: 'set null' }),
    // No foreign key on purpose: the authored assessment can be edited or
    // removed from the workspace while past attempts stay readable.
    courseAssessmentId: uuid('course_assessment_id').notNull(),
    kind: text('kind').$type<SubmissionKind>().notNull(),
    studentId: uuid('student_id').references(() => users.id, { onDelete: 'set null' }),
    status: text('status').$type<SubmissionStatus>().notNull().default('in_progress'),
    attemptNumber: integer('attempt_number').notNull().default(1),
    presentedQuestions: jsonb('presented_questions').$type<PresentedQuestion[]>().notNull().default([]),
    answers: jsonb('answers').$type<SubmissionAnswer[]>().notNull().default([]),
    timeLimitExpiresAt: timestamp('time_limit_expires_at', { withTimezone: true }),
    text: varchar('text', { length: 50_000 }),
    attachments: jsonb('attachments').$type<UploadedAsset[]>().notNull().default([]),
    rubricScores: jsonb('rubric_scores').$type<RubricScore[]>().notNull().default([]),
    score: numeric('score', { mode: 'number' }),
    maxScore: numeric('max_score', { mode: 'number' }),
    passed: boolean('passed'),
    feedback: varchar('feedback', { length: 10_000 }),
    gradedBy: uuid('graded_by').references(() => users.id, { onDelete: 'set null' }),
    gradedAt: timestamp('graded_at', { withTimezone: true }),
    questionResults: jsonb('question_results').$type<QuestionResult[]>().notNull().default([]),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    assessmentTitleSnapshot: varchar('assessment_title_snapshot', { length: 160 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('assessment_submissions_course_assessment_student_status_idx').on(
      table.courseId,
      table.courseAssessmentId,
      table.studentId,
      table.status
    ),
    index('assessment_submissions_student_submitted_idx').on(table.studentId, table.submittedAt),
    index('assessment_submissions_course_submitted_idx').on(table.courseId, table.submittedAt),
    // At most one active attempt per learner per assessment, enforced by the
    // database so concurrent start requests cannot create two.
    uniqueIndex('assessment_submissions_one_in_progress_unique')
      .on(table.courseId, table.courseAssessmentId, table.studentId)
      .where(sql`${table.status} = 'in_progress'`),
    check('assessment_submissions_kind_check', sql`${table.kind} in ('quiz', 'assignment')`),
    check(
      'assessment_submissions_status_check',
      sql`${table.status} in ('in_progress', 'submitted', 'graded')`
    ),
  ]
)

export const achievements = pgTable(
  'achievements',
  {
    id: id(),
    // SET NULL: certificates stay verifiable after learner/course deletion.
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    courseId: uuid('course_id').references(() => courses.id, { onDelete: 'set null' }),
    score: varchar('score', { length: 32 }).notNull(),
    gradeLetter: varchar('grade_letter', { length: 8 }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull().defaultNow(),
    certificate: varchar('certificate', { length: 64 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('achievements_course_user_idx').on(table.courseId, table.userId),
    uniqueIndex('achievements_certificate_unique')
      .on(table.certificate)
      .where(sql`${table.certificate} is not null`),
    // One certificate per learner per course while both still exist — closes
    // the double-issue race the Mongo version had to accept.
    uniqueIndex('achievements_course_user_unique')
      .on(table.courseId, table.userId)
      .where(sql`${table.courseId} is not null and ${table.userId} is not null`),
  ]
)

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: id(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: varchar('action', { length: 120 }).notNull(),
    targetType: varchar('target_type', { length: 60 }).notNull(),
    // Polymorphic target (User/Course/Organization/...), so no foreign key.
    targetId: uuid('target_id').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'cascade',
    }),
    createdAt: createdAt(),
  },
  (table) => [
    index('audit_logs_org_created_idx').on(table.organizationId, table.createdAt),
    index('audit_logs_actor_created_idx').on(table.actorId, table.createdAt),
  ]
)

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').$type<NotificationType>().notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    body: varchar('body', { length: 2_000 }).notNull(),
    link: varchar('link', { length: 2_048 }),
    read: boolean('read').notNull().default(false),
    createdAt: createdAt(),
  },
  (table) => [
    index('notifications_user_read_created_idx').on(table.userId, table.read, table.createdAt),
    check(
      'notifications_type_check',
      sql`${table.type} in ('quiz_graded', 'assignment_graded', 'certificate_issued')`
    ),
  ]
)

export const moduleItemComments = pgTable(
  'module_item_comments',
  {
    id: id(),
    courseId: uuid('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    moduleItemId: uuid('module_item_id')
      .notNull()
      .references(() => moduleItems.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    comment: text('comment').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('module_item_comments_item_created_idx').on(table.moduleItemId, table.createdAt),
    index('module_item_comments_course_idx').on(table.courseId),
  ]
)

export const schema = {
  users,
  sessions,
  organizations,
  organizationMembers,
  invitations,
  courses,
  courseModules,
  moduleItems,
  courseAssessments,
  assessmentQuestions,
  rubricCriteria,
  courseEnrollments,
  enrollmentCompletedItems,
  assessmentSubmissions,
  achievements,
  auditLogs,
  notifications,
  moduleItemComments,
}
