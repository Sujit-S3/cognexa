import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'

// lectures.controller.ts now calls achievement.service.ts (evaluateCourseCompletion), which logs
// through config/logger.ts -> config/env.ts — env vars must exist before that first import.
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let enrollAtomic: typeof import('../repositories/courses').enrollAtomic
let getCommentThread: typeof import('../repositories/misc').getCommentThread
let listAchievementsForUser: typeof import('../repositories/misc').listAchievementsForUser
let makeUser: typeof import('./fixtures').makeUser
let makeCourse: typeof import('./fixtures').makeCourse
let lectures: typeof import('../modules/lectures/lectures.controller')
let invokeMiddleware: typeof import('./testHttp').invokeMiddleware
let mockReq: typeof import('./testHttp').mockReq
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ enrollAtomic } = await import('../repositories/courses'))
  ;({ getCommentThread, listAchievementsForUser } = await import('../repositories/misc'))
  ;({ makeUser, makeCourse } = await import('./fixtures'))
  lectures = await import('../modules/lectures/lectures.controller')
  ;({ invokeMiddleware, mockReq } = await import('./testHttp'))
  ;({ connectTestDb, disconnectTestDb, clearTestDb } = await import('./testDb'))
  await connectTestDb()
})

afterEach(async () => {
  await clearTestDb()
})

afterAll(async () => {
  await disconnectTestDb()
})

// Enrollments/submissions carry real foreign keys now, so the user has to be
// a real row; only the {_id, role} shape the controller reads is faked.
async function createUser(role: 'student' | 'instructor' | 'admin' = 'student') {
  const user = await makeUser({ role })
  return { _id: user._id, role: user.role }
}

async function createCourseWithEnrollment(studentId: string) {
  return makeCourse({
    name: 'Systems Thinking',
    createdBy: randomUUID(),
    modules: [
      {
        title: 'Module 1',
        order: 0,
        moduleItems: [
          { title: 'Welcome', type: 'markdown', order: 0, content: '# Hi', isPreview: false },
          { title: 'Deep dive', type: 'pdf', order: 1, url: 'https://example.com/a.pdf', isPreview: false },
        ],
      },
    ],
    enrollments: [{ user: studentId, enrolledAs: 'student', completedItems: [] }],
  })
}

describe('GET /courses/:courseId/lectures/:moduleItemId', () => {
  it('returns item detail with completion state for an enrolled student', async () => {
    const student = await createUser()
    const course = await createCourseWithEnrollment(student._id)
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()

    const { res } = await invokeMiddleware(
      lectures.getModuleItem,
      mockReq({ params: { courseId: course._id.toString(), moduleItemId: itemId }, user: student })
    )

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ title: 'Welcome', completed: false }))
  })

  it('allows a global admin to view content without a per-course enrollment', async () => {
    const admin = await createUser('admin')
    const course = await createCourseWithEnrollment((await createUser())._id)
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()

    const { res, next } = await invokeMiddleware(
      lectures.getModuleItem,
      mockReq({ params: { courseId: course._id.toString(), moduleItemId: itemId }, user: admin })
    )

    expect(next).not.toHaveBeenCalled()
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ completed: false }))
  })

  it('rejects a user with no enrollment on the course', async () => {
    const outsider = await createUser()
    const course = await createCourseWithEnrollment((await createUser())._id)
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()

    const { next } = await invokeMiddleware(
      lectures.getModuleItem,
      mockReq({ params: { courseId: course._id.toString(), moduleItemId: itemId }, user: outsider })
    )

    expect(next).toHaveBeenCalledTimes(1)
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
  })

  it('404s for a module item id that does not exist on the course', async () => {
    const student = await createUser()
    const course = await createCourseWithEnrollment(student._id)

    const { next } = await invokeMiddleware(
      lectures.getModuleItem,
      mockReq({
        params: { courseId: course._id.toString(), moduleItemId: randomUUID() },
        user: student,
      })
    )

    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 404 })
  })
})

describe('POST /courses/:courseId/lectures/:moduleItemId/complete', () => {
  it('marks an item complete and returns updated progress', async () => {
    const student = await createUser()
    const course = await createCourseWithEnrollment(student._id)
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()
    const req = mockReq({ params: { courseId: course._id.toString(), moduleItemId: itemId }, user: student })

    const { res } = await invokeMiddleware(lectures.markComplete, req)

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ completedCount: 1, totalCount: 2, percent: 50 })
    )
  })

  it('is idempotent under repeated completion of the same item', async () => {
    const student = await createUser()
    const course = await createCourseWithEnrollment(student._id)
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()
    const buildReq = () =>
      mockReq({ params: { courseId: course._id.toString(), moduleItemId: itemId }, user: student })

    await invokeMiddleware(lectures.markComplete, buildReq())
    const { res } = await invokeMiddleware(lectures.markComplete, buildReq())

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ completedCount: 1 }))
  })

  it('reflects as completed on a subsequent item fetch', async () => {
    const student = await createUser()
    const course = await createCourseWithEnrollment(student._id)
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()
    const buildReq = () =>
      mockReq({ params: { courseId: course._id.toString(), moduleItemId: itemId }, user: student })

    await invokeMiddleware(lectures.markComplete, buildReq())
    const { res } = await invokeMiddleware(lectures.getModuleItem, buildReq())

    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ completed: true }))
  })

  it('issues a certificate once completing this item finishes the course (no other requirements)', async () => {
    const student = await createUser()
    const course = await makeCourse({
      name: 'One Lesson Course',
      createdBy: randomUUID(),
      modules: [
        {
          title: 'Module 1',
          order: 0,
          moduleItems: [{ title: 'Only lesson', type: 'markdown', order: 0, content: 'x', isPreview: false }],
        },
      ],
      assessments: [],
      enrollments: [{ user: student._id, enrolledAs: 'student', completedItems: [] }],
    })
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()

    await invokeMiddleware(
      lectures.markComplete,
      mockReq({ params: { courseId: course._id.toString(), moduleItemId: itemId }, user: student })
    )

    const achievements = (await listAchievementsForUser(student._id)).filter(
      (achievement) =>
        typeof achievement.course === 'object' &&
        achievement.course !== null &&
        achievement.course.id === course._id
    )
    expect(achievements).toHaveLength(1)
  })
})

describe('POST /courses/:courseId/lectures/:moduleItemId/comments', () => {
  it('never creates two comment threads for the same lesson under concurrent first-comments', async () => {
    const studentA = await createUser()
    const studentB = await createUser()
    const course = await createCourseWithEnrollment(studentA._id)
    await enrollAtomic(course.id, studentB._id, 'student')
    const itemId = course.modules[0]!.moduleItems[0]!._id.toString()

    // Two "concurrent" first-comments on the same lesson — before the atomic upsert fix, both
    // could find no existing thread and both create a separate document, silently losing one.
    await Promise.all([
      invokeMiddleware(
        lectures.createComment,
        mockReq({
          params: { courseId: course._id.toString(), moduleItemId: itemId },
          user: studentA,
          body: { comment: 'First!' },
        })
      ),
      invokeMiddleware(
        lectures.createComment,
        mockReq({
          params: { courseId: course._id.toString(), moduleItemId: itemId },
          user: studentB,
          body: { comment: 'Also first!' },
        })
      ),
    ])

    // Comments are one row each now — there is no thread document to
    // duplicate; the single thread view for the lesson must hold both.
    const thread = await getCommentThread(course.id, itemId)
    expect(thread).not.toBeNull()
    expect(thread!.comments).toHaveLength(2)
  })
})
