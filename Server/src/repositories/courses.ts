import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { getDb, isUuid, type Executor, type Tx } from '../db/client'
import {
  assessmentQuestions,
  courseAssessments,
  courseEnrollments,
  courseModules,
  courses,
  enrollmentCompletedItems,
  moduleItemComments,
  moduleItems,
  rubricCriteria,
  type CourseLevel,
  type CourseStatus,
  type EnrollmentRole,
  type UploadedAsset,
} from '../db/schema'
import { computeCourseProgress, getEnrollment } from '../domain/courseLogic'
import type {
  CourseAssessmentRecord,
  CourseModuleRecord,
  CourseRecord,
  EnrollmentRecord,
} from '../domain/types'
import { findUserSummaries } from './users'

type CourseRow = typeof courses.$inferSelect

export interface CourseWriteInput {
  name: string
  subtitle?: string | null
  description?: string | null
  createdBy?: string | null
  lastEditedBy?: string | null
  files?: string[]
  image?: string | null
  thumbnail?: UploadedAsset | null
  banner?: UploadedAsset | null
  backgroundColor?: string
  category?: string | null
  tags?: string[]
  language?: string
  level?: CourseLevel
  durationMinutes?: number | null
  prerequisites?: string[]
  pricing?: { model: 'free' | 'paid'; amount: number; currency: string }
  seo?: { title?: string | null; description?: string | null; slug?: string | null }
  status?: CourseStatus
  reviewNotes?: string | null
  reviewSubmittedAt?: Date | null
  publishedAt?: Date | null
  modules?: WorkspaceModuleInput[]
  assessments?: WorkspaceAssessmentInput[]
  enrollments?: Array<{
    user: string
    enrolledAs: EnrollmentRole
    completedItems?: string[]
    lastAccessedItemId?: string | null
    lastAccessedAt?: Date | null
  }>
}

export interface WorkspaceLessonInput {
  _id?: string
  id?: string
  title: string
  type: CourseModuleRecord['moduleItems'][number]['type']
  order: number
  description?: string | null
  url?: string | null
  content?: string | null
  durationMinutes?: number | null
  isPreview?: boolean
  asset?: UploadedAsset | null
}

export interface WorkspaceModuleInput {
  _id?: string
  id?: string
  title: string
  description?: string | null
  order: number
  moduleItems: WorkspaceLessonInput[]
}

export interface WorkspaceQuestionInput {
  _id?: string
  id?: string
  prompt: string
  type: CourseAssessmentRecord['questions'][number]['type']
  options?: string[]
  correctAnswers?: string[]
  explanation?: string | null
  points: number
  pool?: string | null
}

export interface WorkspaceRubricInput {
  _id?: string
  id?: string
  title: string
  description?: string | null
  points: number
}

export interface WorkspaceAssessmentInput {
  _id?: string
  id?: string
  kind: 'quiz' | 'assignment'
  title: string
  instructions?: string | null
  order: number
  visibility: 'draft' | 'published'
  questions?: WorkspaceQuestionInput[]
  randomizeQuestions?: boolean
  randomizeAnswers?: boolean
  passingScore?: number
  timeLimitMinutes?: number | null
  questionPoolSize?: number | null
  dueDate?: Date | null
  attachments?: UploadedAsset[]
  rubric?: WorkspaceRubricInput[]
  submissionLimit?: number
}

function courseRowValues(input: Partial<CourseWriteInput>): Partial<CourseRow> {
  const values: Partial<CourseRow> = {}
  if (input.name !== undefined) values.name = input.name.trim()
  if (input.subtitle !== undefined) values.subtitle = input.subtitle
  if (input.description !== undefined) values.description = input.description
  if (input.createdBy !== undefined) values.createdBy = input.createdBy
  if (input.lastEditedBy !== undefined) values.lastEditedBy = input.lastEditedBy
  if (input.files !== undefined) values.files = input.files
  if (input.image !== undefined) values.image = input.image
  if (input.thumbnail !== undefined) values.thumbnail = input.thumbnail
  if (input.banner !== undefined) values.banner = input.banner
  if (input.backgroundColor !== undefined) values.backgroundColor = input.backgroundColor
  if (input.category !== undefined) values.category = input.category
  if (input.tags !== undefined) values.tags = input.tags
  if (input.language !== undefined) values.language = input.language
  if (input.level !== undefined) values.level = input.level
  if (input.durationMinutes !== undefined) values.durationMinutes = input.durationMinutes
  if (input.prerequisites !== undefined) values.prerequisites = input.prerequisites
  if (input.pricing !== undefined) {
    values.pricingModel = input.pricing.model
    values.pricingAmount = input.pricing.amount
    values.pricingCurrency = input.pricing.currency.toUpperCase()
  }
  if (input.seo !== undefined) {
    values.seoTitle = input.seo.title ?? null
    values.seoDescription = input.seo.description ?? null
    values.seoSlug = input.seo.slug ? input.seo.slug.toLowerCase() : null
  }
  if (input.status !== undefined) values.status = input.status
  if (input.reviewNotes !== undefined) values.reviewNotes = input.reviewNotes
  if (input.reviewSubmittedAt !== undefined) values.reviewSubmittedAt = input.reviewSubmittedAt
  if (input.publishedAt !== undefined) values.publishedAt = input.publishedAt
  return values
}

async function assembleCourses(executor: Executor, rows: CourseRow[]): Promise<CourseRecord[]> {
  if (!rows.length) return []
  const courseIds = rows.map((row) => row.id)
  const [moduleRows, itemRows, assessmentRows, enrollmentRows] = await Promise.all([
    executor
      .select()
      .from(courseModules)
      .where(inArray(courseModules.courseId, courseIds))
      .orderBy(asc(courseModules.sortOrder), asc(courseModules.id)),
    executor
      .select()
      .from(moduleItems)
      .where(inArray(moduleItems.courseId, courseIds))
      .orderBy(asc(moduleItems.sortOrder), asc(moduleItems.id)),
    executor
      .select()
      .from(courseAssessments)
      .where(inArray(courseAssessments.courseId, courseIds))
      .orderBy(asc(courseAssessments.sortOrder), asc(courseAssessments.id)),
    executor
      .select()
      .from(courseEnrollments)
      .where(inArray(courseEnrollments.courseId, courseIds))
      .orderBy(asc(courseEnrollments.createdAt), asc(courseEnrollments.id)),
  ])
  const assessmentIds = assessmentRows.map((row) => row.id)
  const enrollmentIds = enrollmentRows.map((row) => row.id)
  const [questionRows, rubricRows, completedRows] = await Promise.all([
    assessmentIds.length
      ? executor
          .select()
          .from(assessmentQuestions)
          .where(inArray(assessmentQuestions.assessmentId, assessmentIds))
          .orderBy(asc(assessmentQuestions.sortOrder), asc(assessmentQuestions.id))
      : Promise.resolve([]),
    assessmentIds.length
      ? executor
          .select()
          .from(rubricCriteria)
          .where(inArray(rubricCriteria.assessmentId, assessmentIds))
          .orderBy(asc(rubricCriteria.sortOrder), asc(rubricCriteria.id))
      : Promise.resolve([]),
    enrollmentIds.length
      ? executor
          .select()
          .from(enrollmentCompletedItems)
          .where(inArray(enrollmentCompletedItems.enrollmentId, enrollmentIds))
      : Promise.resolve([]),
  ])

  return rows.map((row) => ({
    id: row.id,
    _id: row.id,
    name: row.name,
    subtitle: row.subtitle,
    description: row.description,
    createdBy: row.createdBy,
    lastEditedBy: row.lastEditedBy,
    files: row.files,
    image: row.image,
    thumbnail: row.thumbnail,
    banner: row.banner,
    backgroundColor: row.backgroundColor,
    category: row.category,
    tags: row.tags,
    language: row.language,
    level: row.level,
    durationMinutes: row.durationMinutes,
    prerequisites: row.prerequisites,
    pricing: { model: row.pricingModel, amount: row.pricingAmount, currency: row.pricingCurrency },
    seo: { title: row.seoTitle, description: row.seoDescription, slug: row.seoSlug },
    modules: moduleRows
      .filter((moduleRow) => moduleRow.courseId === row.id)
      .map((moduleRow) => ({
        id: moduleRow.id,
        _id: moduleRow.id,
        title: moduleRow.title,
        description: moduleRow.description,
        order: moduleRow.sortOrder,
        moduleItems: itemRows
          .filter((item) => item.moduleId === moduleRow.id)
          .map((item) => ({
            id: item.id,
            _id: item.id,
            title: item.title,
            type: item.type,
            order: item.sortOrder,
            description: item.description,
            url: item.url,
            content: item.content,
            durationMinutes: item.durationMinutes,
            isPreview: item.isPreview,
            asset: item.asset,
          })),
      })),
    assessments: assessmentRows
      .filter((assessment) => assessment.courseId === row.id)
      .map((assessment) => ({
        id: assessment.id,
        _id: assessment.id,
        kind: assessment.kind,
        title: assessment.title,
        instructions: assessment.instructions,
        order: assessment.sortOrder,
        visibility: assessment.visibility,
        questions: questionRows
          .filter((question) => question.assessmentId === assessment.id)
          .map((question) => ({
            id: question.id,
            _id: question.id,
            prompt: question.prompt,
            type: question.type,
            options: question.options,
            correctAnswers: question.correctAnswers,
            explanation: question.explanation,
            points: question.points,
            pool: question.pool,
          })),
        randomizeQuestions: assessment.randomizeQuestions,
        randomizeAnswers: assessment.randomizeAnswers,
        passingScore: assessment.passingScore,
        timeLimitMinutes: assessment.timeLimitMinutes,
        questionPoolSize: assessment.questionPoolSize,
        dueDate: assessment.dueDate,
        attachments: assessment.attachments,
        rubric: rubricRows
          .filter((criterion) => criterion.assessmentId === assessment.id)
          .map((criterion) => ({
            id: criterion.id,
            _id: criterion.id,
            title: criterion.title,
            description: criterion.description,
            points: criterion.points,
          })),
        submissionLimit: assessment.submissionLimit,
      })),
    status: row.status,
    reviewNotes: row.reviewNotes,
    reviewSubmittedAt: row.reviewSubmittedAt,
    publishedAt: row.publishedAt,
    draftVersion: row.draftVersion,
    enrollments: enrollmentRows
      .filter((enrollment) => enrollment.courseId === row.id)
      .map((enrollment) => ({
        id: enrollment.id,
        _id: enrollment.id,
        user: enrollment.userId,
        enrolledAs: enrollment.enrolledAs,
        completedItems: completedRows
          .filter((completed) => completed.enrollmentId === enrollment.id)
          .map((completed) => completed.moduleItemId),
        lastAccessedItemId: enrollment.lastAccessedItemId,
        lastAccessedAt: enrollment.lastAccessedAt,
        createdAt: enrollment.createdAt,
      })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }))
}

export async function getCourseById(id: string, executor: Executor = getDb()): Promise<CourseRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor.select().from(courses).where(eq(courses.id, id)).limit(1)
  if (!row) return null
  const [record] = await assembleCourses(executor, [row])
  return record!
}

export async function getCoursesByIds(ids: string[], executor: Executor = getDb()): Promise<CourseRecord[]> {
  const valid = ids.filter(isUuid)
  if (!valid.length) return []
  const rows = await executor.select().from(courses).where(inArray(courses.id, valid))
  const records = await assembleCourses(executor, rows)
  const byId = new Map(records.map((record) => [record.id, record]))
  return valid.map((id) => byId.get(id)).filter((record): record is CourseRecord => Boolean(record))
}

// Replace creator/enrollment user ids with summary objects (the old populate()).
export async function populateCourseUsers(
  records: CourseRecord[],
  fields: Array<'name' | 'username' | 'email' | 'photo' | 'code' | 'lastSeenAt'> = [
    'name',
    'username',
    'email',
    'photo',
  ],
  executor: Executor = getDb()
): Promise<CourseRecord[]> {
  const ids = new Set<string>()
  for (const record of records) {
    if (typeof record.createdBy === 'string') ids.add(record.createdBy)
    for (const enrollment of record.enrollments) {
      if (typeof enrollment.user === 'string') ids.add(enrollment.user)
    }
  }
  const summaries = await findUserSummaries([...ids], fields, executor)
  for (const record of records) {
    if (typeof record.createdBy === 'string') {
      record.createdBy = summaries.get(record.createdBy) ?? null
    }
    for (const enrollment of record.enrollments) {
      if (typeof enrollment.user === 'string') {
        enrollment.user = summaries.get(enrollment.user) ?? null
      }
    }
  }
  return records
}

async function insertCurriculum(
  tx: Tx,
  courseId: string,
  modules: WorkspaceModuleInput[],
  assessments: WorkspaceAssessmentInput[],
  preserveIds: Set<string> | false
): Promise<void> {
  for (const [moduleIndex, courseModule] of modules.entries()) {
    const moduleId =
      preserveIds &&
      preserveIds.has((courseModule._id ?? courseModule.id) as string) &&
      isUuid(courseModule._id ?? courseModule.id)
        ? (courseModule._id ?? courseModule.id)!
        : undefined
    const [moduleRow] = await tx
      .insert(courseModules)
      .values({
        ...(moduleId ? { id: moduleId } : {}),
        courseId,
        title: courseModule.title,
        description: courseModule.description ?? null,
        sortOrder: courseModule.order ?? moduleIndex,
      })
      .returning({ id: courseModules.id })
    for (const [itemIndex, item] of courseModule.moduleItems.entries()) {
      const itemId =
        preserveIds && preserveIds.has((item._id ?? item.id) as string) && isUuid(item._id ?? item.id)
          ? (item._id ?? item.id)!
          : undefined
      await tx.insert(moduleItems).values({
        ...(itemId ? { id: itemId } : {}),
        moduleId: moduleRow!.id,
        courseId,
        title: item.title,
        type: item.type,
        sortOrder: item.order ?? itemIndex,
        description: item.description ?? null,
        url: item.url ?? null,
        content: item.content ?? null,
        durationMinutes: item.durationMinutes ?? null,
        isPreview: item.isPreview ?? false,
        asset: item.asset ?? null,
      })
    }
  }

  for (const [assessmentIndex, assessment] of assessments.entries()) {
    const assessmentId =
      preserveIds &&
      preserveIds.has((assessment._id ?? assessment.id) as string) &&
      isUuid(assessment._id ?? assessment.id)
        ? (assessment._id ?? assessment.id)!
        : undefined
    const [assessmentRow] = await tx
      .insert(courseAssessments)
      .values({
        ...(assessmentId ? { id: assessmentId } : {}),
        courseId,
        kind: assessment.kind,
        title: assessment.title,
        instructions: assessment.instructions ?? null,
        sortOrder: assessment.order ?? assessmentIndex,
        visibility: assessment.visibility,
        randomizeQuestions: assessment.randomizeQuestions ?? false,
        randomizeAnswers: assessment.randomizeAnswers ?? false,
        passingScore: assessment.passingScore ?? 70,
        timeLimitMinutes: assessment.timeLimitMinutes ?? null,
        questionPoolSize: assessment.questionPoolSize ?? null,
        dueDate: assessment.dueDate ?? null,
        attachments: assessment.attachments ?? [],
        submissionLimit: assessment.submissionLimit ?? 1,
      })
      .returning({ id: courseAssessments.id })
    for (const [questionIndex, question] of (assessment.questions ?? []).entries()) {
      const questionId =
        preserveIds &&
        preserveIds.has((question._id ?? question.id) as string) &&
        isUuid(question._id ?? question.id)
          ? (question._id ?? question.id)!
          : undefined
      await tx.insert(assessmentQuestions).values({
        ...(questionId ? { id: questionId } : {}),
        assessmentId: assessmentRow!.id,
        prompt: question.prompt,
        type: question.type,
        options: question.options ?? [],
        correctAnswers: question.correctAnswers ?? [],
        explanation: question.explanation ?? null,
        points: question.points,
        pool: question.pool ?? null,
        sortOrder: questionIndex,
      })
    }
    for (const [criterionIndex, criterion] of (assessment.rubric ?? []).entries()) {
      const criterionId =
        preserveIds &&
        preserveIds.has((criterion._id ?? criterion.id) as string) &&
        isUuid(criterion._id ?? criterion.id)
          ? (criterion._id ?? criterion.id)!
          : undefined
      await tx.insert(rubricCriteria).values({
        ...(criterionId ? { id: criterionId } : {}),
        assessmentId: assessmentRow!.id,
        title: criterion.title,
        description: criterion.description ?? null,
        points: criterion.points,
        sortOrder: criterionIndex,
      })
    }
  }
}

export async function createCourse(
  input: CourseWriteInput,
  executor: Executor = getDb()
): Promise<CourseRecord> {
  const run = async (tx: Tx): Promise<string> => {
    const [row] = await tx
      .insert(courses)
      .values({ name: input.name.trim(), ...courseRowValues(input) })
      .returning({ id: courses.id })
    await insertCurriculum(tx, row!.id, input.modules ?? [], input.assessments ?? [], false)
    // Curriculum ids are freshly minted on create, so enrollment pointers that referenced
    // client-side temporary ids are dropped rather than violating foreign keys.
    const itemRows = await tx
      .select({ id: moduleItems.id })
      .from(moduleItems)
      .where(eq(moduleItems.courseId, row!.id))
    const validItemIds = new Set(itemRows.map((item) => item.id))
    for (const enrollment of input.enrollments ?? []) {
      const [enrollmentRow] = await tx
        .insert(courseEnrollments)
        .values({
          courseId: row!.id,
          userId: enrollment.user,
          enrolledAs: enrollment.enrolledAs,
          lastAccessedItemId:
            enrollment.lastAccessedItemId && validItemIds.has(enrollment.lastAccessedItemId)
              ? enrollment.lastAccessedItemId
              : null,
          lastAccessedAt: enrollment.lastAccessedAt ?? null,
        })
        .returning({ id: courseEnrollments.id })
      for (const itemId of enrollment.completedItems ?? []) {
        if (validItemIds.has(itemId)) {
          await tx
            .insert(enrollmentCompletedItems)
            .values({ enrollmentId: enrollmentRow!.id, moduleItemId: itemId })
            .onConflictDoNothing()
        }
      }
    }
    return row!.id
  }
  const courseId =
    'transaction' in executor && typeof executor.transaction === 'function'
      ? await (executor as ReturnType<typeof getDb>).transaction(run)
      : await run(executor as Tx)
  const created = await getCourseById(courseId, executor)
  return created!
}

export async function updateCourseFields(
  id: string,
  input: Partial<CourseWriteInput>,
  executor: Executor = getDb()
): Promise<CourseRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor
    .update(courses)
    .set({ ...courseRowValues(input), updatedAt: new Date() })
    .where(eq(courses.id, id))
    .returning({ id: courses.id })
  if (!row) return null
  return getCourseById(id, executor)
}

export async function deleteCourse(id: string, executor: Executor = getDb()): Promise<boolean> {
  if (!isUuid(id)) return false
  const deleted = await executor.delete(courses).where(eq(courses.id, id)).returning({ id: courses.id })
  return deleted.length > 0
}

export async function listPublishedCourses(executor: Executor = getDb()): Promise<CourseRecord[]> {
  const rows = await executor
    .select()
    .from(courses)
    .where(eq(courses.status, 'published'))
    .orderBy(desc(courses.createdAt), desc(courses.id))
  return assembleCourses(executor, rows)
}

export interface CoursePrivilegeView extends Record<string, unknown> {
  status: string
  enrolled: boolean
  privilege?: string
}

// Port of the old Course.getCoursesWithPrivilege: published courses plus the
// viewer's own/enrolled ones, with gated content stripped for non-members.
export async function listCoursesWithPrivilege(
  userId: string,
  globalRole?: string,
  executor: Executor = getDb()
): Promise<CoursePrivilegeView[]> {
  let rows: CourseRow[]
  if (globalRole === 'admin') {
    rows = await executor.select().from(courses).orderBy(desc(courses.updatedAt), desc(courses.id))
  } else {
    const enrolledCourseIds = executor
      .select({ courseId: courseEnrollments.courseId })
      .from(courseEnrollments)
      .where(eq(courseEnrollments.userId, userId))
    rows = await executor
      .select()
      .from(courses)
      .where(
        or(
          eq(courses.status, 'published'),
          eq(courses.createdBy, userId),
          inArray(courses.id, enrolledCourseIds)
        )
      )
      .orderBy(desc(courses.updatedAt), desc(courses.id))
  }
  const records = await assembleCourses(executor, rows)
  await populateCourseUsers(records, ['name', 'username', 'email', 'code', 'photo'], executor)

  return records.map((course) => {
    const enrollment = getEnrollment(course, userId)
    const isAdmin = globalRole === 'admin'
    const isCreator =
      (typeof course.createdBy === 'object' && course.createdBy?._id === userId) ||
      course.createdBy === userId
    const privilege = isAdmin ? 'admin' : (enrollment?.enrolledAs ?? (isCreator ? 'instructor' : undefined))

    const result: Record<string, unknown> = {
      ...course,
      enrolled: Boolean(privilege),
      ...(privilege ? { privilege } : {}),
    }

    if (!['instructor', 'admin'].includes(String(privilege))) {
      result.progress = privilege ? computeCourseProgress(course, userId) : null
      delete result.enrollments
      result.assessments = course.assessments
        .filter((assessment) => assessment.visibility === 'published')
        .map(({ questions, ...assessment }) => ({
          ...assessment,
          questionCount: questions.length,
        }))
      if (!privilege) {
        result.modules = course.modules.map((courseModule) => ({
          ...courseModule,
          moduleItems: courseModule.moduleItems.map(
            ({ url: _url, content: _content, asset: _asset, ...item }) => item
          ),
        }))
      }
    }
    return result as CoursePrivilegeView
  })
}

export async function listManagedCourses(
  userId: string,
  globalRole: string,
  executor: Executor = getDb()
): Promise<CourseRecord[]> {
  let rows: CourseRow[]
  if (globalRole === 'admin') {
    rows = await executor.select().from(courses).orderBy(desc(courses.updatedAt), desc(courses.id))
  } else {
    const instructorCourseIds = executor
      .select({ courseId: courseEnrollments.courseId })
      .from(courseEnrollments)
      .where(and(eq(courseEnrollments.userId, userId), eq(courseEnrollments.enrolledAs, 'instructor')))
    rows = await executor
      .select()
      .from(courses)
      .where(or(eq(courses.createdBy, userId), inArray(courses.id, instructorCourseIds)))
      .orderBy(desc(courses.updatedAt), desc(courses.id))
  }
  const records = await assembleCourses(executor, rows)
  await populateCourseUsers(records, ['name', 'email', 'photo', 'lastSeenAt'], executor)
  return records
}

export async function listCoursesEnrolledBy(
  userIds: string[],
  executor: Executor = getDb()
): Promise<CourseRecord[]> {
  const valid = userIds.filter(isUuid)
  if (!valid.length) return []
  const courseIds = executor
    .select({ courseId: courseEnrollments.courseId })
    .from(courseEnrollments)
    .where(inArray(courseEnrollments.userId, valid))
  const rows = await executor.select().from(courses).where(inArray(courses.id, courseIds))
  return assembleCourses(executor, rows)
}

// Atomic enroll: the unique (course, user) constraint makes concurrent
// duplicate enrolls resolve to exactly one success; null means already enrolled.
export async function enrollAtomic(
  courseId: string,
  userId: string,
  privilege: EnrollmentRole,
  executor: Executor = getDb()
): Promise<EnrollmentRecord | null> {
  if (!isUuid(courseId) || !isUuid(userId)) return null
  const [row] = await executor
    .insert(courseEnrollments)
    .values({ courseId, userId, enrolledAs: privilege })
    .onConflictDoNothing({ target: [courseEnrollments.courseId, courseEnrollments.userId] })
    .returning()
  if (!row) return null
  return {
    id: row.id,
    _id: row.id,
    user: row.userId,
    enrolledAs: row.enrolledAs,
    completedItems: [],
    lastAccessedItemId: row.lastAccessedItemId,
    lastAccessedAt: row.lastAccessedAt,
    createdAt: row.createdAt,
  }
}

export async function unenroll(
  courseId: string,
  userId: string,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(courseId) || !isUuid(userId)) return false
  const deleted = await executor
    .delete(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.userId, userId)))
    .returning({ id: courseEnrollments.id })
  return deleted.length > 0
}

export async function updateEnrollmentRole(
  courseId: string,
  enrollmentId: string,
  enrolledAs: EnrollmentRole,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(courseId) || !isUuid(enrollmentId)) return false
  const updated = await executor
    .update(courseEnrollments)
    .set({ enrolledAs })
    .where(and(eq(courseEnrollments.id, enrollmentId), eq(courseEnrollments.courseId, courseId)))
    .returning({ id: courseEnrollments.id })
  return updated.length > 0
}

export async function touchLastAccessed(
  courseId: string,
  userId: string,
  itemId: string,
  executor: Executor = getDb()
): Promise<void> {
  if (!isUuid(courseId) || !isUuid(userId) || !isUuid(itemId)) return
  await executor
    .update(courseEnrollments)
    .set({ lastAccessedItemId: itemId, lastAccessedAt: new Date() })
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.userId, userId)))
}

// Idempotent completion: the (enrollment, item) primary key means concurrent
// mark-complete requests can never duplicate or regress progress.
export async function markItemComplete(
  courseId: string,
  userId: string,
  itemId: string,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(courseId) || !isUuid(userId) || !isUuid(itemId)) return false
  const [enrollment] = await executor
    .select({ id: courseEnrollments.id })
    .from(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.userId, userId)))
    .limit(1)
  if (!enrollment) return false
  await executor
    .insert(enrollmentCompletedItems)
    .values({ enrollmentId: enrollment.id, moduleItemId: itemId })
    .onConflictDoNothing()
  await touchLastAccessed(courseId, userId, itemId, executor)
  return true
}

export class DraftVersionConflict extends Error {
  latestVersion: number
  constructor(latestVersion: number) {
    super('This draft was updated in another session')
    this.latestVersion = latestVersion
  }
}

export interface WorkspaceSaveInput extends CourseWriteInput {
  modules: WorkspaceModuleInput[]
  assessments: WorkspaceAssessmentInput[]
}

// Whole-workspace autosave in one transaction. Existing curriculum rows keep
// their UUIDs (so learner progress/comments/submission references survive);
// client-generated temporary ids become fresh UUIDs. The draftVersion check
// and increment are a single conditional UPDATE — optimistic concurrency
// cannot be raced.
export async function saveCourseWorkspace(
  courseId: string,
  workspace: WorkspaceSaveInput,
  expectedDraftVersion: number | undefined,
  lastEditedBy: string,
  executor: Executor = getDb()
): Promise<CourseRecord | null> {
  if (!isUuid(courseId)) return null
  const db = executor as ReturnType<typeof getDb>
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ draftVersion: courses.draftVersion })
      .from(courses)
      .where(eq(courses.id, courseId))
      .limit(1)
    if (!current) return null
    if (expectedDraftVersion && expectedDraftVersion !== current.draftVersion) {
      throw new DraftVersionConflict(current.draftVersion)
    }

    const updated = await tx
      .update(courses)
      .set({
        ...courseRowValues(workspace),
        lastEditedBy,
        draftVersion: sql`${courses.draftVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(
        expectedDraftVersion
          ? and(eq(courses.id, courseId), eq(courses.draftVersion, expectedDraftVersion))
          : eq(courses.id, courseId)
      )
      .returning({ id: courses.id, draftVersion: courses.draftVersion })
    if (!updated.length) {
      const [latest] = await tx
        .select({ draftVersion: courses.draftVersion })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1)
      throw new DraftVersionConflict(latest?.draftVersion ?? current.draftVersion)
    }

    // Snapshot learner state tied to item ids before replacing curriculum:
    // completed items and last-accessed pointers for surviving items are
    // restored after the rewrite.
    const enrollmentRows = await tx
      .select()
      .from(courseEnrollments)
      .where(eq(courseEnrollments.courseId, courseId))
    const enrollmentIds = enrollmentRows.map((row) => row.id)
    const completedRows = enrollmentIds.length
      ? await tx
          .select()
          .from(enrollmentCompletedItems)
          .where(inArray(enrollmentCompletedItems.enrollmentId, enrollmentIds))
      : []
    const commentRows = await tx
      .select()
      .from(moduleItemComments)
      .where(eq(moduleItemComments.courseId, courseId))

    // Only ids that already belong to this course may be preserved; anything
    // else (client temp ids, stale ids) gets a fresh UUID.
    const existingIds = new Set<string>()
    for (const table of [courseModules, moduleItems, courseAssessments]) {
      const rows = await tx.select({ id: table.id }).from(table).where(eq(table.courseId, courseId))
      rows.forEach((row) => existingIds.add(row.id))
    }
    const existingAssessmentIds = [...existingIds]
    if (existingAssessmentIds.length) {
      const [questionIds, rubricIds] = await Promise.all([
        tx
          .select({ id: assessmentQuestions.id })
          .from(assessmentQuestions)
          .where(inArray(assessmentQuestions.assessmentId, existingAssessmentIds)),
        tx
          .select({ id: rubricCriteria.id })
          .from(rubricCriteria)
          .where(inArray(rubricCriteria.assessmentId, existingAssessmentIds)),
      ])
      questionIds.forEach((row) => existingIds.add(row.id))
      rubricIds.forEach((row) => existingIds.add(row.id))
    }

    await tx.delete(courseModules).where(eq(courseModules.courseId, courseId))
    await tx.delete(courseAssessments).where(eq(courseAssessments.courseId, courseId))
    await insertCurriculum(tx, courseId, workspace.modules, workspace.assessments, existingIds)

    const survivingItemIds = new Set(
      (
        await tx.select({ id: moduleItems.id }).from(moduleItems).where(eq(moduleItems.courseId, courseId))
      ).map((row) => row.id)
    )
    for (const completed of completedRows) {
      if (survivingItemIds.has(completed.moduleItemId)) {
        await tx
          .insert(enrollmentCompletedItems)
          .values({
            enrollmentId: completed.enrollmentId,
            moduleItemId: completed.moduleItemId,
            completedAt: completed.completedAt,
          })
          .onConflictDoNothing()
      }
    }
    for (const comment of commentRows) {
      if (survivingItemIds.has(comment.moduleItemId)) {
        await tx.insert(moduleItemComments).values(comment).onConflictDoNothing()
      }
    }
    for (const enrollment of enrollmentRows) {
      if (enrollment.lastAccessedItemId && survivingItemIds.has(enrollment.lastAccessedItemId)) {
        await tx
          .update(courseEnrollments)
          .set({ lastAccessedItemId: enrollment.lastAccessedItemId })
          .where(eq(courseEnrollments.id, enrollment.id))
      }
    }

    const [record] = await assembleCourses(tx, [
      ...(await tx.select().from(courses).where(eq(courses.id, courseId)).limit(1)),
    ])
    return record ?? null
  })
}

export async function transitionCourseStatus(
  courseId: string,
  input: {
    status: CourseStatus
    reviewNotes?: string | null
    lastEditedBy: string
    reviewSubmittedAt?: Date
    publishedAt?: Date
    publishAssessments?: boolean
  },
  executor: Executor = getDb()
): Promise<CourseRecord | null> {
  if (!isUuid(courseId)) return null
  const db = executor as ReturnType<typeof getDb>
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(courses)
      .set({
        status: input.status,
        reviewNotes: input.reviewNotes ?? null,
        lastEditedBy: input.lastEditedBy,
        draftVersion: sql`${courses.draftVersion} + 1`,
        ...(input.reviewSubmittedAt ? { reviewSubmittedAt: input.reviewSubmittedAt } : {}),
        ...(input.publishedAt ? { publishedAt: input.publishedAt } : {}),
        updatedAt: new Date(),
      })
      .where(eq(courses.id, courseId))
      .returning({ id: courses.id })
    if (!row) return null
    if (input.publishAssessments) {
      await tx
        .update(courseAssessments)
        .set({ visibility: 'published' })
        .where(eq(courseAssessments.courseId, courseId))
    }
    const [record] = await assembleCourses(tx, [
      ...(await tx.select().from(courses).where(eq(courses.id, courseId)).limit(1)),
    ])
    return record ?? null
  })
}

// Single-module / single-item edits used by the legacy curriculum endpoints.
export async function addCourseModule(
  courseId: string,
  input: { title: string; description?: string | null },
  executor: Executor = getDb()
): Promise<CourseRecord | null> {
  if (!isUuid(courseId)) return null
  const existing = await executor
    .select({ id: courseModules.id })
    .from(courseModules)
    .where(eq(courseModules.courseId, courseId))
  await executor.insert(courseModules).values({
    courseId,
    title: input.title,
    description: input.description ?? null,
    sortOrder: existing.length,
  })
  await executor.update(courses).set({ updatedAt: new Date() }).where(eq(courses.id, courseId))
  return getCourseById(courseId, executor)
}

export async function updateCourseModule(
  courseId: string,
  moduleId: string,
  input: { title?: string; description?: string | null; order?: number },
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(courseId) || !isUuid(moduleId)) return false
  const updated = await executor
    .update(courseModules)
    .set({
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.order !== undefined ? { sortOrder: input.order } : {}),
    })
    .where(and(eq(courseModules.id, moduleId), eq(courseModules.courseId, courseId)))
    .returning({ id: courseModules.id })
  return updated.length > 0
}

export async function deleteCourseModule(
  courseId: string,
  moduleId: string,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(courseId) || !isUuid(moduleId)) return false
  const deleted = await executor
    .delete(courseModules)
    .where(and(eq(courseModules.id, moduleId), eq(courseModules.courseId, courseId)))
    .returning({ id: courseModules.id })
  return deleted.length > 0
}

export async function addModuleItem(
  courseId: string,
  moduleId: string,
  input: Omit<WorkspaceLessonInput, 'order'>,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(courseId) || !isUuid(moduleId)) return false
  const existing = await executor
    .select({ id: moduleItems.id })
    .from(moduleItems)
    .where(eq(moduleItems.moduleId, moduleId))
  await executor.insert(moduleItems).values({
    moduleId,
    courseId,
    title: input.title,
    type: input.type,
    sortOrder: existing.length,
    description: input.description ?? null,
    url: input.url ?? null,
    content: input.content ?? null,
    durationMinutes: input.durationMinutes ?? null,
    isPreview: input.isPreview ?? false,
    asset: input.asset ?? null,
  })
  return true
}

export async function updateModuleItem(
  moduleId: string,
  itemId: string,
  input: Partial<WorkspaceLessonInput>,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(moduleId) || !isUuid(itemId)) return false
  const updated = await executor
    .update(moduleItems)
    .set({
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
      ...(input.content !== undefined ? { content: input.content } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.durationMinutes !== undefined ? { durationMinutes: input.durationMinutes } : {}),
      ...(input.isPreview !== undefined ? { isPreview: input.isPreview } : {}),
      ...(input.asset !== undefined ? { asset: input.asset } : {}),
      ...(input.order !== undefined ? { sortOrder: input.order } : {}),
    })
    .where(and(eq(moduleItems.id, itemId), eq(moduleItems.moduleId, moduleId)))
    .returning({ id: moduleItems.id })
  return updated.length > 0
}

export async function deleteModuleItem(
  moduleId: string,
  itemId: string,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(moduleId) || !isUuid(itemId)) return false
  const deleted = await executor
    .delete(moduleItems)
    .where(and(eq(moduleItems.id, itemId), eq(moduleItems.moduleId, moduleId)))
    .returning({ id: moduleItems.id })
  return deleted.length > 0
}
