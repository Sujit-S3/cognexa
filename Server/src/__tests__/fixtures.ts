import { randomUUID } from 'node:crypto'
import type { CourseRecord, UserRecord } from '../domain/types'
import { createCourse, type CourseWriteInput } from '../repositories/courses'
import { createUser, findUserById, type CreateUserInput } from '../repositories/users'

// Shared fixture builders for the Postgres-backed suite. They replace the old
// Model.create(...) calls: same defaults the Mongoose fixtures used, real rows
// through the repositories the app itself uses.

export function uniqueSuffix(): string {
  return randomUUID().replaceAll('-', '')
}

export async function makeUser(overrides: Partial<CreateUserInput> = {}): Promise<UserRecord> {
  const suffix = uniqueSuffix()
  return createUser({
    username: `user-${suffix}`,
    name: 'Test User',
    email: `user-${suffix}@example.com`,
    password: 'correct-horse-battery',
    mobile: '555-010-1234',
    ...overrides,
  })
}

export async function makeCourse(overrides: Partial<CourseWriteInput> = {}): Promise<CourseRecord> {
  // Foreign keys are real now: a made-up creator id cannot be stored. Keep the
  // creator only when that user actually exists, mirroring a deleted creator.
  let createdBy = overrides.createdBy ?? null
  if (createdBy && !(await findUserById(createdBy))) createdBy = null
  let lastEditedBy = overrides.lastEditedBy ?? createdBy
  if (lastEditedBy && !(await findUserById(lastEditedBy))) lastEditedBy = null

  return createCourse({
    name: 'Systems Thinking',
    status: 'published',
    modules: [],
    assessments: [],
    enrollments: [],
    ...overrides,
    createdBy,
    lastEditedBy,
  })
}
