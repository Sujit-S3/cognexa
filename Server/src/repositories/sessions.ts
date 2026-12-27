import { and, count, desc, eq, gt, sql } from 'drizzle-orm'
import { getDb, isUuid, type Executor } from '../db/client'
import { sessions } from '../db/schema'
import type { SessionRecord } from '../domain/types'

type SessionRow = typeof sessions.$inferSelect

function toRecord(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    _id: row.id,
    user: row.userId,
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt,
    lastSeenAt: row.lastSeenAt,
    userAgent: row.userAgent,
    ipHash: row.ipHash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export interface CreateSessionInput {
  user: string
  tokenHash: string
  expiresAt: Date
  lastSeenAt?: Date
  userAgent?: string
  ipHash?: string
}

export async function createSession(
  input: CreateSessionInput,
  executor: Executor = getDb()
): Promise<SessionRecord> {
  const [row] = await executor
    .insert(sessions)
    .values({
      userId: input.user,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      lastSeenAt: input.lastSeenAt ?? new Date(),
      userAgent: input.userAgent,
      ipHash: input.ipHash,
    })
    .returning()
  return toRecord(row!)
}

export async function findSessionByTokenHash(
  tokenHash: string,
  executor: Executor = getDb()
): Promise<SessionRecord | null> {
  const [row] = await executor
    .select()
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, new Date())))
    .limit(1)
  return row ? toRecord(row) : null
}

// Compare-and-swap rotation: the WHERE clause re-checks the old token hash, so
// only one concurrent rotation/replay can succeed.
export async function rotateSessionRecord(
  sessionId: string,
  currentTokenHash: string,
  next: { tokenHash: string; expiresAt: Date; userAgent?: string; ipHash?: string },
  executor: Executor = getDb()
): Promise<SessionRecord | null> {
  if (!isUuid(sessionId)) return null
  const [row] = await executor
    .update(sessions)
    .set({
      tokenHash: next.tokenHash,
      expiresAt: next.expiresAt,
      lastSeenAt: new Date(),
      userAgent: next.userAgent,
      ipHash: next.ipHash,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(sessions.id, sessionId),
        eq(sessions.tokenHash, currentTokenHash),
        gt(sessions.expiresAt, new Date())
      )
    )
    .returning()
  return row ? toRecord(row) : null
}

export async function listActiveSessions(
  userId: string,
  executor: Executor = getDb()
): Promise<SessionRecord[]> {
  if (!isUuid(userId)) return []
  const rows = await executor
    .select()
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.lastSeenAt))
  return rows.map(toRecord)
}

export async function deleteSessionsForUser(userId: string, executor: Executor = getDb()): Promise<number> {
  if (!isUuid(userId)) return 0
  const deleted = await executor
    .delete(sessions)
    .where(eq(sessions.userId, userId))
    .returning({ id: sessions.id })
  return deleted.length
}

export async function deleteSessionByTokenHash(
  tokenHash: string,
  executor: Executor = getDb()
): Promise<boolean> {
  const deleted = await executor
    .delete(sessions)
    .where(eq(sessions.tokenHash, tokenHash))
    .returning({ id: sessions.id })
  return deleted.length > 0
}

export async function deleteSessionById(sessionId: string, executor: Executor = getDb()): Promise<boolean> {
  if (!isUuid(sessionId)) return false
  const deleted = await executor
    .delete(sessions)
    .where(eq(sessions.id, sessionId))
    .returning({ id: sessions.id })
  return deleted.length > 0
}

export async function deleteOwnedSession(
  sessionId: string,
  userId: string,
  executor: Executor = getDb()
): Promise<SessionRecord | null> {
  if (!isUuid(sessionId) || !isUuid(userId)) return null
  const [row] = await executor
    .delete(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
    .returning()
  return row ? toRecord(row) : null
}

export async function countSessions(executor: Executor = getDb()): Promise<number> {
  const [row] = await executor.select({ value: count() }).from(sessions)
  return row?.value ?? 0
}

// Expired rows are rejected at read time; this sweep is housekeeping so the
// table does not grow forever (Postgres has no TTL index).
export async function deleteExpiredSessions(executor: Executor = getDb()): Promise<number> {
  const deleted = await executor
    .delete(sessions)
    .where(sql`${sessions.expiresAt} <= now()`)
    .returning({ id: sessions.id })
  return deleted.length
}
