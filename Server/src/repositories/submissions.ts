import { and, count, desc, eq, inArray, isNotNull, ne } from 'drizzle-orm'
import { getDb, isUuid, type Executor } from '../db/client'
import {
  assessmentSubmissions,
  type PresentedQuestion,
  type QuestionResult,
  type RubricScore,
  type SubmissionAnswer,
  type SubmissionKind,
  type SubmissionStatus,
  type UploadedAsset,
} from '../db/schema'
import type { AssessmentSubmissionRecord } from '../domain/types'
import { findUserSummaries } from './users'

type SubmissionRow = typeof assessmentSubmissions.$inferSelect

function toRecord(row: SubmissionRow): AssessmentSubmissionRecord {
  return {
    id: row.id,
    _id: row.id,
    course: row.courseId,
    courseAssessmentId: row.courseAssessmentId,
    kind: row.kind,
    student: row.studentId,
    status: row.status,
    attemptNumber: row.attemptNumber,
    presentedQuestions: row.presentedQuestions,
    answers: row.answers,
    timeLimitExpiresAt: row.timeLimitExpiresAt,
    text: row.text,
    attachments: row.attachments,
    rubricScores: row.rubricScores,
    score: row.score,
    maxScore: row.maxScore,
    passed: row.passed,
    feedback: row.feedback,
    gradedBy: row.gradedBy,
    gradedAt: row.gradedAt,
    questionResults: row.questionResults,
    startedAt: row.startedAt,
    submittedAt: row.submittedAt,
    assessmentTitleSnapshot: row.assessmentTitleSnapshot,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export interface CreateSubmissionInput {
  course: string
  courseAssessmentId: string
  kind: SubmissionKind
  student: string
  status?: SubmissionStatus
  attemptNumber: number
  presentedQuestions?: PresentedQuestion[]
  answers?: SubmissionAnswer[]
  timeLimitExpiresAt?: Date | null
  text?: string | null
  attachments?: UploadedAsset[]
  assessmentTitleSnapshot: string
  startedAt?: Date
  // Set when seeding an already-finished attempt (tests, data migration).
  rubricScores?: RubricScore[]
  score?: number | null
  maxScore?: number | null
  passed?: boolean | null
  feedback?: string | null
  gradedBy?: string | null
  gradedAt?: Date | null
  questionResults?: QuestionResult[]
  submittedAt?: Date | null
}

export async function createSubmission(
  input: CreateSubmissionInput,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord> {
  const [row] = await executor
    .insert(assessmentSubmissions)
    .values({
      courseId: input.course,
      courseAssessmentId: input.courseAssessmentId,
      kind: input.kind,
      studentId: input.student,
      status: input.status ?? 'in_progress',
      attemptNumber: input.attemptNumber,
      presentedQuestions: input.presentedQuestions ?? [],
      answers: input.answers ?? [],
      timeLimitExpiresAt: input.timeLimitExpiresAt ?? null,
      text: input.text ?? null,
      attachments: input.attachments ?? [],
      assessmentTitleSnapshot: input.assessmentTitleSnapshot,
      startedAt: input.startedAt ?? new Date(),
      rubricScores: input.rubricScores ?? [],
      score: input.score ?? null,
      maxScore: input.maxScore ?? null,
      passed: input.passed ?? null,
      feedback: input.feedback ?? null,
      gradedBy: input.gradedBy ?? null,
      gradedAt: input.gradedAt ?? null,
      questionResults: input.questionResults ?? [],
      submittedAt: input.submittedAt ?? null,
    })
    .returning()
  return toRecord(row!)
}

export async function getSubmissionById(
  id: string,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor
    .select()
    .from(assessmentSubmissions)
    .where(eq(assessmentSubmissions.id, id))
    .limit(1)
  return row ? toRecord(row) : null
}

export interface AttemptQuery {
  course: string
  courseAssessmentId: string
  student: string
}

function attemptConditions(query: AttemptQuery) {
  return and(
    eq(assessmentSubmissions.courseId, query.course),
    eq(assessmentSubmissions.courseAssessmentId, query.courseAssessmentId),
    eq(assessmentSubmissions.studentId, query.student)
  )
}

export async function findInProgressAttempt(
  query: AttemptQuery,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord | null> {
  const [row] = await executor
    .select()
    .from(assessmentSubmissions)
    .where(and(attemptConditions(query), eq(assessmentSubmissions.status, 'in_progress')))
    .limit(1)
  return row ? toRecord(row) : null
}

export async function findLatestAttempt(
  query: AttemptQuery,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord | null> {
  const [row] = await executor
    .select()
    .from(assessmentSubmissions)
    .where(attemptConditions(query))
    .orderBy(desc(assessmentSubmissions.createdAt), desc(assessmentSubmissions.id))
    .limit(1)
  return row ? toRecord(row) : null
}

export async function countFinishedAttempts(
  query: AttemptQuery,
  executor: Executor = getDb()
): Promise<number> {
  const [row] = await executor
    .select({ value: count() })
    .from(assessmentSubmissions)
    .where(and(attemptConditions(query), ne(assessmentSubmissions.status, 'in_progress')))
  return row?.value ?? 0
}

export interface UpdateSubmissionInput {
  answers?: SubmissionAnswer[]
  text?: string | null
  attachments?: UploadedAsset[]
  rubricScores?: RubricScore[]
  score?: number | null
  maxScore?: number | null
  passed?: boolean | null
  feedback?: string | null
  gradedBy?: string | null
  gradedAt?: Date | null
  questionResults?: QuestionResult[]
  status?: SubmissionStatus
  submittedAt?: Date | null
}

export async function updateSubmission(
  id: string,
  input: UpdateSubmissionInput,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor
    .update(assessmentSubmissions)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(assessmentSubmissions.id, id))
    .returning()
  return row ? toRecord(row) : null
}

export async function listGradedSubmissions(
  courseId: string,
  studentId: string,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord[]> {
  if (!isUuid(courseId) || !isUuid(studentId)) return []
  const rows = await executor
    .select()
    .from(assessmentSubmissions)
    .where(
      and(
        eq(assessmentSubmissions.courseId, courseId),
        eq(assessmentSubmissions.studentId, studentId),
        eq(assessmentSubmissions.status, 'graded')
      )
    )
  return rows.map(toRecord)
}

export async function listAssignmentQueue(
  courseId: string,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord[]> {
  if (!isUuid(courseId)) return []
  const rows = await executor
    .select()
    .from(assessmentSubmissions)
    .where(
      and(
        eq(assessmentSubmissions.courseId, courseId),
        eq(assessmentSubmissions.kind, 'assignment'),
        inArray(assessmentSubmissions.status, ['submitted', 'graded'])
      )
    )
    .orderBy(desc(assessmentSubmissions.submittedAt), desc(assessmentSubmissions.id))
  const records = rows.map(toRecord)
  await populateSubmissionStudents(records, ['name', 'email', 'photo'], executor)
  return records
}

export async function populateSubmissionStudents(
  records: AssessmentSubmissionRecord[],
  fields: Array<'name' | 'username' | 'email' | 'photo' | 'code' | 'lastSeenAt'> = ['name', 'photo'],
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord[]> {
  const ids = records
    .map((record) => (typeof record.student === 'string' ? record.student : null))
    .filter((id): id is string => Boolean(id))
  const summaries = await findUserSummaries(ids, fields, executor)
  for (const record of records) {
    if (typeof record.student === 'string') {
      record.student = summaries.get(record.student) ?? null
    }
  }
  return records
}

export async function listRecentSubmissions(
  courseIds: string[],
  limit: number,
  executor: Executor = getDb()
): Promise<AssessmentSubmissionRecord[]> {
  const valid = courseIds.filter(isUuid)
  if (!valid.length) return []
  const rows = await executor
    .select()
    .from(assessmentSubmissions)
    .where(and(inArray(assessmentSubmissions.courseId, valid), isNotNull(assessmentSubmissions.submittedAt)))
    .orderBy(desc(assessmentSubmissions.submittedAt), desc(assessmentSubmissions.id))
    .limit(limit)
  const records = rows.map(toRecord)
  await populateSubmissionStudents(records, ['name', 'photo'], executor)
  return records
}

export async function countPendingSubmissions(
  courseIds: string[],
  executor: Executor = getDb()
): Promise<number> {
  const valid = courseIds.filter(isUuid)
  if (!valid.length) return 0
  const [row] = await executor
    .select({ value: count() })
    .from(assessmentSubmissions)
    .where(and(inArray(assessmentSubmissions.courseId, valid), eq(assessmentSubmissions.status, 'submitted')))
  return row?.value ?? 0
}
