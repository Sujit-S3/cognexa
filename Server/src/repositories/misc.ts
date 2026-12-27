import { and, asc, count, desc, eq, inArray, isNull } from 'drizzle-orm'
import { getDb, isUuid, type Executor } from '../db/client'
import {
  achievements,
  auditLogs,
  courses,
  moduleItemComments,
  notifications,
  type NotificationType,
} from '../db/schema'
import type {
  AchievementRecord,
  AuditLogRecord,
  LectureCommentsThread,
  NotificationRecord,
} from '../domain/types'
import { findUserSummaries } from './users'

// --- Achievements / certificates -------------------------------------------

type AchievementRow = typeof achievements.$inferSelect

function toAchievement(row: AchievementRow): AchievementRecord {
  return {
    id: row.id,
    _id: row.id,
    user: row.userId,
    course: row.courseId,
    score: row.score,
    gradeLetter: row.gradeLetter,
    finishedAt: row.finishedAt,
    certificate: row.certificate,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

async function populateAchievements(
  records: AchievementRecord[],
  executor: Executor
): Promise<AchievementRecord[]> {
  const userIds = records
    .map((record) => (typeof record.user === 'string' ? record.user : null))
    .filter((id): id is string => Boolean(id))
  const courseIds = records
    .map((record) => (typeof record.course === 'string' ? record.course : null))
    .filter((id): id is string => Boolean(id))
  const [summaries, courseRows] = await Promise.all([
    findUserSummaries(userIds, ['name'], executor),
    courseIds.length
      ? executor
          .select({ id: courses.id, name: courses.name })
          .from(courses)
          .where(inArray(courses.id, courseIds))
      : Promise.resolve([]),
  ])
  const courseNames = new Map(courseRows.map((row) => [row.id, row.name]))
  for (const record of records) {
    if (typeof record.user === 'string') record.user = summaries.get(record.user) ?? null
    if (typeof record.course === 'string') {
      const name = courseNames.get(record.course)
      record.course = name ? { id: record.course, _id: record.course, name } : null
    }
  }
  return records
}

export async function findAchievement(
  courseId: string,
  userId: string,
  executor: Executor = getDb()
): Promise<AchievementRecord | null> {
  if (!isUuid(courseId) || !isUuid(userId)) return null
  const [row] = await executor
    .select()
    .from(achievements)
    .where(and(eq(achievements.courseId, courseId), eq(achievements.userId, userId)))
    .limit(1)
  return row ? toAchievement(row) : null
}

export async function createAchievement(
  input: {
    user: string
    course: string
    score: string
    gradeLetter: string
    finishedAt: Date
    certificate?: string
  },
  executor: Executor = getDb()
): Promise<AchievementRecord> {
  const [row] = await executor
    .insert(achievements)
    .values({
      userId: input.user,
      courseId: input.course,
      score: input.score,
      gradeLetter: input.gradeLetter,
      finishedAt: input.finishedAt,
      certificate: input.certificate,
    })
    .returning()
  return toAchievement(row!)
}

export async function listAchievementsForUser(
  userId: string,
  executor: Executor = getDb()
): Promise<AchievementRecord[]> {
  if (!isUuid(userId)) return []
  const rows = await executor
    .select()
    .from(achievements)
    .where(eq(achievements.userId, userId))
    .orderBy(desc(achievements.finishedAt), desc(achievements.id))
  return populateAchievements(rows.map(toAchievement), executor)
}

export async function getAchievementById(
  id: string,
  executor: Executor = getDb()
): Promise<AchievementRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor.select().from(achievements).where(eq(achievements.id, id)).limit(1)
  if (!row) return null
  const [record] = await populateAchievements([toAchievement(row)], executor)
  return record!
}

export async function getAchievementByCertificateCode(
  code: string,
  executor: Executor = getDb()
): Promise<AchievementRecord | null> {
  const [row] = await executor.select().from(achievements).where(eq(achievements.certificate, code)).limit(1)
  if (!row) return null
  const [record] = await populateAchievements([toAchievement(row)], executor)
  return record!
}

// Distinct (course, user) completion pairs for instructor dashboard counts.
export async function listCompletionPairs(
  courseIds: string[],
  executor: Executor = getDb()
): Promise<Array<{ course: string; user: string }>> {
  const valid = courseIds.filter(isUuid)
  if (!valid.length) return []
  const rows = await executor
    .selectDistinct({ course: achievements.courseId, user: achievements.userId })
    .from(achievements)
    .where(inArray(achievements.courseId, valid))
  return rows.filter((row): row is { course: string; user: string } => Boolean(row.course && row.user))
}

export async function countAchievementsByUser(
  userIds: string[],
  executor: Executor = getDb()
): Promise<Map<string, number>> {
  const valid = userIds.filter(isUuid)
  if (!valid.length) return new Map()
  const rows = await executor
    .select({ user: achievements.userId, value: count() })
    .from(achievements)
    .where(inArray(achievements.userId, valid))
    .groupBy(achievements.userId)
  return new Map(rows.filter((row) => row.user).map((row) => [row.user as string, row.value]))
}

// --- Audit log ---------------------------------------------------------------

type AuditRow = typeof auditLogs.$inferSelect

function toAudit(row: AuditRow): AuditLogRecord {
  return {
    id: row.id,
    _id: row.id,
    actor: row.actorId,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: row.metadata,
    organization: row.organizationId,
    createdAt: row.createdAt,
  }
}

async function populateAuditActors(records: AuditLogRecord[], executor: Executor): Promise<AuditLogRecord[]> {
  const ids = records
    .map((record) => (typeof record.actor === 'string' ? record.actor : null))
    .filter((id): id is string => Boolean(id))
  const summaries = await findUserSummaries(ids, ['name', 'email'], executor)
  for (const record of records) {
    if (typeof record.actor === 'string') record.actor = summaries.get(record.actor) ?? null
  }
  return records
}

export interface RecordAuditEventInput {
  actor: string
  action: string
  targetType: string
  targetId: string
  metadata?: Record<string, unknown>
  organization?: string
}

export async function createAuditLog(
  input: RecordAuditEventInput,
  executor: Executor = getDb()
): Promise<AuditLogRecord> {
  const [row] = await executor
    .insert(auditLogs)
    .values({
      actorId: input.actor,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      metadata: input.metadata,
      organizationId: input.organization,
    })
    .returning()
  return toAudit(row!)
}

export async function listAuditLogs(
  input: { organization?: string; page: number; limit: number },
  executor: Executor = getDb()
): Promise<{ entries: AuditLogRecord[]; total: number }> {
  // Platform-only by default — an admin drilling into one tenant must pass
  // ?organization=<id> explicitly.
  const where = input.organization
    ? eq(auditLogs.organizationId, input.organization)
    : isNull(auditLogs.organizationId)
  const [rows, totalRows] = await Promise.all([
    executor
      .select()
      .from(auditLogs)
      .where(where)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(input.limit)
      .offset((input.page - 1) * input.limit),
    executor.select({ value: count() }).from(auditLogs).where(where),
  ])
  return {
    entries: await populateAuditActors(rows.map(toAudit), executor),
    total: totalRows[0]?.value ?? 0,
  }
}

export async function listOrganizationAuditLogs(
  organizationId: string,
  executor: Executor = getDb()
): Promise<AuditLogRecord[]> {
  if (!isUuid(organizationId)) return []
  const rows = await executor
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.organizationId, organizationId))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(200)
  return populateAuditActors(rows.map(toAudit), executor)
}

// --- Notifications -----------------------------------------------------------

type NotificationRow = typeof notifications.$inferSelect

function toNotification(row: NotificationRow): NotificationRecord {
  return {
    id: row.id,
    _id: row.id,
    user: row.userId,
    type: row.type,
    title: row.title,
    body: row.body,
    link: row.link,
    read: row.read,
    createdAt: row.createdAt,
  }
}

export async function createNotificationRecord(
  input: { user: string; type: NotificationType; title: string; body: string; link?: string },
  executor: Executor = getDb()
): Promise<NotificationRecord> {
  const [row] = await executor
    .insert(notifications)
    .values({
      userId: input.user,
      type: input.type,
      title: input.title,
      body: input.body,
      link: input.link,
    })
    .returning()
  return toNotification(row!)
}

export async function listNotifications(
  userId: string,
  executor: Executor = getDb()
): Promise<NotificationRecord[]> {
  if (!isUuid(userId)) return []
  const rows = await executor
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(50)
  return rows.map(toNotification)
}

export async function countUnreadNotifications(
  userId: string,
  executor: Executor = getDb()
): Promise<number> {
  if (!isUuid(userId)) return 0
  const [row] = await executor
    .select({ value: count() })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.read, false)))
  return row?.value ?? 0
}

export async function markNotificationRead(
  notificationId: string,
  userId: string,
  executor: Executor = getDb()
): Promise<NotificationRecord | null> {
  if (!isUuid(notificationId) || !isUuid(userId)) return null
  const [row] = await executor
    .update(notifications)
    .set({ read: true })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, userId)))
    .returning()
  return row ? toNotification(row) : null
}

export async function markAllNotificationsRead(userId: string, executor: Executor = getDb()): Promise<void> {
  if (!isUuid(userId)) return
  await executor
    .update(notifications)
    .set({ read: true })
    .where(and(eq(notifications.userId, userId), eq(notifications.read, false)))
}

// --- Lecture comments ----------------------------------------------------------

async function loadThread(
  courseId: string,
  moduleItemId: string,
  executor: Executor
): Promise<LectureCommentsThread | null> {
  const rows = await executor
    .select()
    .from(moduleItemComments)
    .where(eq(moduleItemComments.moduleItemId, moduleItemId))
    .orderBy(asc(moduleItemComments.createdAt), asc(moduleItemComments.id))
  if (!rows.length) return null
  const summaries = await findUserSummaries(
    rows.map((row) => row.userId).filter((id): id is string => Boolean(id)),
    ['name', 'username', 'photo'],
    executor
  )
  return {
    courseId: rows[0]!.courseId,
    moduleItemId,
    comments: rows.map((row) => ({
      id: row.id,
      _id: row.id,
      user: row.userId ? (summaries.get(row.userId) ?? null) : null,
      comment: row.comment,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
  }
}

export async function getCommentThread(
  courseId: string,
  moduleItemId: string,
  executor: Executor = getDb()
): Promise<LectureCommentsThread | null> {
  if (!isUuid(moduleItemId)) return null
  return loadThread(courseId, moduleItemId, executor)
}

export async function addComment(
  courseId: string,
  moduleItemId: string,
  userId: string,
  comment: string,
  executor: Executor = getDb()
): Promise<LectureCommentsThread> {
  await executor.insert(moduleItemComments).values({
    courseId,
    moduleItemId,
    userId,
    comment,
  })
  const thread = await loadThread(courseId, moduleItemId, executor)
  return thread!
}

export async function getComment(
  moduleItemId: string,
  commentId: string,
  executor: Executor = getDb()
): Promise<{ id: string; user: string | null } | null> {
  if (!isUuid(moduleItemId) || !isUuid(commentId)) return null
  const [row] = await executor
    .select({ id: moduleItemComments.id, userId: moduleItemComments.userId })
    .from(moduleItemComments)
    .where(and(eq(moduleItemComments.id, commentId), eq(moduleItemComments.moduleItemId, moduleItemId)))
    .limit(1)
  return row ? { id: row.id, user: row.userId } : null
}

export async function deleteComment(
  courseId: string,
  moduleItemId: string,
  commentId: string,
  executor: Executor = getDb()
): Promise<LectureCommentsThread | null> {
  if (!isUuid(commentId)) return null
  await executor.delete(moduleItemComments).where(eq(moduleItemComments.id, commentId))
  const thread = await loadThread(courseId, moduleItemId, executor)
  return thread ?? { courseId, moduleItemId, comments: [] }
}
