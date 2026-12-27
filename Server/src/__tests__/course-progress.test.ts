import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { CourseRecord, EnrollmentRecord, ModuleItemType } from '../domain/types'

// The repositories/fixtures import config/env.ts transitively — env vars must
// exist before that first import, so set them and defer the imports under
// test (Pattern B, as in courses.controller.test.ts).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let computeCourseProgress: typeof import('../domain/courseLogic').computeCourseProgress
let getModuleItem: typeof import('../domain/courseLogic').getModuleItem
let getCourseById: typeof import('../repositories/courses').getCourseById
let markItemComplete: typeof import('../repositories/courses').markItemComplete
let makeUser: typeof import('./fixtures').makeUser
let makeCourse: typeof import('./fixtures').makeCourse
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ computeCourseProgress, getModuleItem } = await import('../domain/courseLogic'))
  ;({ getCourseById, markItemComplete } = await import('../repositories/courses'))
  ;({ makeUser, makeCourse } = await import('./fixtures'))
  ;({ connectTestDb, disconnectTestDb, clearTestDb } = await import('./testDb'))
  await connectTestDb()
})

afterEach(async () => {
  await clearTestDb()
})

afterAll(async () => {
  await disconnectTestDb()
})

function moduleItem(title: string, type: ModuleItemType, order: number) {
  const id = randomUUID()
  return { id, _id: id, title, type, order, isPreview: false }
}

function buildCourse(): Pick<CourseRecord, 'modules' | 'enrollments'> {
  const module1Id = randomUUID()
  const module2Id = randomUUID()
  return {
    modules: [
      {
        id: module1Id,
        _id: module1Id,
        title: 'Module 1',
        order: 0,
        moduleItems: [moduleItem('Item 1', 'video', 0), moduleItem('Item 2', 'pdf', 1)],
      },
      {
        id: module2Id,
        _id: module2Id,
        title: 'Module 2',
        order: 1,
        moduleItems: [moduleItem('Item 3', 'markdown', 0)],
      },
    ],
    enrollments: [],
  }
}

function enrollment(userId: string, completedItems: string[]): EnrollmentRecord {
  const id = randomUUID()
  return {
    id,
    _id: id,
    user: userId,
    enrolledAs: 'student',
    completedItems,
    createdAt: new Date(),
  }
}

describe('course progress (pure)', () => {
  it('finds a module item nested under any module', () => {
    const course = buildCourse()
    const itemId = course.modules[1]!.moduleItems[0]!.id
    expect(getModuleItem(course, itemId)?.title).toBe('Item 3')
    expect(getModuleItem(course, randomUUID())).toBeNull()
  })

  it('returns null progress for a user with no enrollment', () => {
    expect(computeCourseProgress(buildCourse(), randomUUID())).toBeNull()
  })

  it('computes percent from the enrollment completedItems, not the client', () => {
    const course = buildCourse()
    const userId = randomUUID()
    const firstItemId = course.modules[0]!.moduleItems[0]!.id
    course.enrollments.push(enrollment(userId, [firstItemId]))

    expect(computeCourseProgress(course, userId)).toMatchObject({
      completedCount: 1,
      totalCount: 3,
      percent: 33,
    })
  })

  it('ignores completedItems that no longer resolve to a real module item', () => {
    const course = buildCourse()
    const userId = randomUUID()
    course.enrollments.push(enrollment(userId, [randomUUID()]))

    expect(computeCourseProgress(course, userId)).toMatchObject({
      completedCount: 0,
      totalCount: 3,
      percent: 0,
    })
  })
})

describe('course progress (markItemComplete idempotency, PGlite)', () => {
  it('marking the same item complete twice never duplicates or regresses progress', async () => {
    const student = await makeUser({ role: 'student' })
    // Curriculum ids are freshly minted on createCourse — read the item id
    // back from the returned record rather than predefining it.
    const created = await makeCourse({
      name: 'Systems Thinking',
      modules: [
        {
          title: 'Module 1',
          order: 0,
          moduleItems: [
            { title: 'Item 1', type: 'video', order: 0, isPreview: false },
            { title: 'Item 2', type: 'pdf', order: 1, isPreview: false },
          ],
        },
        {
          title: 'Module 2',
          order: 1,
          moduleItems: [{ title: 'Item 3', type: 'markdown', order: 0, isPreview: false }],
        },
      ],
      enrollments: [{ user: student.id, enrolledAs: 'student', completedItems: [] }],
    })

    const itemId = created.modules[0]!.moduleItems[0]!.id
    const markComplete = () => markItemComplete(created.id, student.id, itemId)

    await Promise.all([markComplete(), markComplete()])

    const reloaded = await getCourseById(created.id)
    expect(reloaded).not.toBeNull()
    expect(computeCourseProgress(reloaded!, student.id)).toMatchObject({
      completedCount: 1,
      totalCount: 3,
    })
  })
})
