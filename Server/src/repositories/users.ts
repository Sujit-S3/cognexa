import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import validator from 'validator'
import { and, asc, count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm'
import { env } from '../config/env'
import { getDb, isUuid, type Executor } from '../db/client'
import { courseEnrollments, organizationMembers, users, type UserRole } from '../db/schema'
import { serializeUser, type UserRecord, type UserSummary } from '../domain/types'

type UserRow = typeof users.$inferSelect

function toRecord(row: UserRow, enrollments: string[], organizations: string[]): UserRecord {
  const record: UserRecord = {
    id: row.id,
    _id: row.id,
    username: row.username,
    name: row.name,
    email: row.email,
    photo: row.photo,
    passwordHash: row.passwordHash,
    passwordChangedAt: row.passwordChangedAt,
    passwordResetToken: row.passwordResetToken,
    passwordResetValidity: row.passwordResetValidity,
    isActive: row.isActive,
    lastSeenAt: row.lastSeenAt,
    code: row.code,
    mobile: row.mobile,
    invalidatedTokens: row.invalidatedTokens,
    role: row.role,
    enrollments,
    organizations,
    isEmailRegistered: row.isEmailRegistered,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    toJSON() {
      return serializeUser(record)
    },
  }
  return record
}

async function attachRelations(executor: Executor, rows: UserRow[]): Promise<UserRecord[]> {
  if (!rows.length) return []
  const ids = rows.map((row) => row.id)
  const [enrollmentRows, memberRows] = await Promise.all([
    executor
      .select({ userId: courseEnrollments.userId, courseId: courseEnrollments.courseId })
      .from(courseEnrollments)
      .where(inArray(courseEnrollments.userId, ids))
      .orderBy(asc(courseEnrollments.createdAt)),
    executor
      .select({ userId: organizationMembers.userId, organizationId: organizationMembers.organizationId })
      .from(organizationMembers)
      .where(inArray(organizationMembers.userId, ids))
      .orderBy(asc(organizationMembers.joinedAt)),
  ])
  return rows.map((row) =>
    toRecord(
      row,
      enrollmentRows.filter((entry) => entry.userId === row.id).map((entry) => entry.courseId),
      memberRows.filter((entry) => entry.userId === row.id).map((entry) => entry.organizationId)
    )
  )
}

export interface CreateUserInput {
  username: string
  name: string
  email: string
  photo?: string
  password: string
  code?: number
  mobile: string
  role?: UserRole
  isActive?: boolean
  isEmailRegistered?: boolean
  lastSeenAt?: Date
}

// Validation mirrors the old Mongoose schema rules so API behaviour (422s on
// bad email / phone / weak password) does not change with the database.
export function validateUserFields(input: { email?: string; mobile?: string; password?: string }): void {
  if (input.email !== undefined && !validator.isEmail(input.email)) {
    throw Object.assign(new Error('Email is invalid'), { name: 'ValidationError' })
  }
  if (input.mobile !== undefined && !/^\d{3}-\d{3}-\d{4}$/.test(input.mobile)) {
    throw Object.assign(new Error(`${input.mobile} is not a valid phone number!`), {
      name: 'ValidationError',
    })
  }
  if (input.password !== undefined) {
    if (input.password.length < 8) {
      throw Object.assign(new Error('Password must be at least 8 characters'), {
        name: 'ValidationError',
      })
    }
    if (input.password.toLowerCase().includes('password')) {
      throw Object.assign(new Error('Password cannot contain "password"'), {
        name: 'ValidationError',
      })
    }
  }
}

export async function createUser(input: CreateUserInput, executor: Executor = getDb()): Promise<UserRecord> {
  validateUserFields(input)
  const passwordHash = await bcrypt.hash(input.password.trim(), 10)
  const [row] = await executor
    .insert(users)
    .values({
      username: input.username.trim().toLowerCase(),
      name: input.name,
      email: input.email.trim().toLowerCase(),
      photo: input.photo,
      passwordHash,
      code: input.code,
      mobile: input.mobile,
      role: input.role ?? 'student',
      isActive: input.isActive ?? true,
      isEmailRegistered: input.isEmailRegistered ?? false,
      lastSeenAt: input.lastSeenAt,
    })
    .returning()
  const [record] = await attachRelations(executor, [row!])
  return record!
}

export async function findUserById(id: string, executor: Executor = getDb()): Promise<UserRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor.select().from(users).where(eq(users.id, id)).limit(1)
  if (!row) return null
  const [record] = await attachRelations(executor, [row])
  return record!
}

export async function findUserByEmail(
  email: string,
  executor: Executor = getDb()
): Promise<UserRecord | null> {
  const [row] = await executor
    .select()
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .limit(1)
  if (!row) return null
  const [record] = await attachRelations(executor, [row])
  return record!
}

export async function findUsersByIds(ids: string[], executor: Executor = getDb()): Promise<UserRecord[]> {
  const valid = ids.filter(isUuid)
  if (!valid.length) return []
  const rows = await executor.select().from(users).where(inArray(users.id, valid))
  return attachRelations(executor, rows)
}

export function toUserSummary(
  user: UserRecord,
  fields: Array<'name' | 'username' | 'email' | 'photo' | 'code' | 'lastSeenAt'> = [
    'name',
    'username',
    'email',
    'photo',
  ]
): UserSummary {
  const summary: UserSummary = { id: user.id, _id: user._id, name: user.name }
  for (const field of fields) {
    if (field !== 'name') summary[field] = user[field] as never
  }
  return summary
}

export async function findUserSummaries(
  ids: string[],
  fields?: Parameters<typeof toUserSummary>[1],
  executor: Executor = getDb()
): Promise<Map<string, UserSummary>> {
  const records = await findUsersByIds(ids, executor)
  return new Map(records.map((record) => [record.id, toUserSummary(record, fields)]))
}

export async function findByCredentials(
  email: string,
  password: string,
  executor: Executor = getDb()
): Promise<UserRecord> {
  const user = await findUserByEmail(email, executor)
  if (!user) throw new Error('Unable to login')
  const isMatch = await bcrypt.compare(password, user.passwordHash)
  if (!isMatch) throw new Error('Unable to login')
  // Same generic failure as a bad password — a deactivated account shouldn't
  // be a distinguishable oracle for account enumeration.
  if (!user.isActive) throw new Error('Unable to login')
  return user
}

export function generateAuthToken(user: Pick<UserRecord, 'id'>): string {
  return jwt.sign({ sub: user.id, type: 'access' }, env.SECRET_KEY, {
    expiresIn: env.JWT_EXPIRES_IN_SECONDS,
  })
}

export interface UpdateUserInput {
  username?: string
  name?: string
  email?: string
  photo?: string
  password?: string
  passwordResetToken?: string | null
  passwordResetValidity?: Date | null
  isActive?: boolean
  lastSeenAt?: Date
  code?: number | null
  mobile?: string
  role?: UserRole
  isEmailRegistered?: boolean
  invalidatedTokens?: string[]
}

export async function updateUser(
  id: string,
  input: UpdateUserInput,
  executor: Executor = getDb()
): Promise<UserRecord | null> {
  if (!isUuid(id)) return null
  validateUserFields(input)
  const { password, ...rest } = input
  const values: Partial<UserRow> = {
    ...rest,
    ...(rest.username !== undefined ? { username: rest.username.trim().toLowerCase() } : {}),
    ...(rest.email !== undefined ? { email: rest.email.trim().toLowerCase() } : {}),
    updatedAt: new Date(),
  }
  if (password !== undefined) {
    values.passwordHash = await bcrypt.hash(password.trim(), 10)
    // Backdated by a second so tokens issued in the same second as the
    // change are not instantly invalidated (matches the old pre-save hook).
    values.passwordChangedAt = new Date(Date.now() - 1000)
  }
  const [row] = await executor.update(users).set(values).where(eq(users.id, id)).returning()
  if (!row) return null
  const [record] = await attachRelations(executor, [row])
  return record!
}

export async function deleteUser(id: string, executor: Executor = getDb()): Promise<boolean> {
  if (!isUuid(id)) return false
  const deleted = await executor.delete(users).where(eq(users.id, id)).returning({ id: users.id })
  return deleted.length > 0
}

// Auth middleware lookup: active user whose token has not been invalidated.
export async function findActiveUserForToken(
  id: string,
  token: string,
  executor: Executor = getDb()
): Promise<UserRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor
    .select()
    .from(users)
    .where(
      and(eq(users.id, id), eq(users.isActive, true), sql`not (${token} = any(${users.invalidatedTokens}))`)
    )
    .limit(1)
  if (!row) return null
  const [record] = await attachRelations(executor, [row])
  return record!
}

export async function findUserByResetToken(
  tokenHash: string,
  executor: Executor = getDb()
): Promise<UserRecord | null> {
  const [row] = await executor
    .select()
    .from(users)
    .where(and(eq(users.passwordResetToken, tokenHash), sql`${users.passwordResetValidity} > now()`))
    .limit(1)
  if (!row) return null
  const [record] = await attachRelations(executor, [row])
  return record!
}

export interface ListUsersInput {
  search?: string
  role?: string
  page: number
  limit: number
}

export async function listUsers(
  input: ListUsersInput,
  executor: Executor = getDb()
): Promise<{ users: UserRecord[]; total: number }> {
  const conditions = []
  if (input.role) conditions.push(eq(users.role, input.role as UserRole))
  if (input.search) {
    const pattern = `%${input.search.replace(/[%_\\]/g, '\\$&')}%`
    conditions.push(
      or(ilike(users.name, pattern), ilike(users.email, pattern), ilike(users.username, pattern))
    )
  }
  const where = conditions.length ? and(...conditions) : undefined
  const [rows, totalRows] = await Promise.all([
    executor
      .select()
      .from(users)
      .where(where)
      .orderBy(desc(users.createdAt), desc(users.id))
      .limit(input.limit)
      .offset((input.page - 1) * input.limit),
    executor.select({ value: count() }).from(users).where(where),
  ])
  return { users: await attachRelations(executor, rows), total: totalRows[0]?.value ?? 0 }
}

export async function countUsers(executor: Executor = getDb()): Promise<number> {
  const [row] = await executor.select({ value: count() }).from(users)
  return row?.value ?? 0
}
