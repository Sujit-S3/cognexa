import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

// The controller imports config/env.ts transitively — env vars must exist before that first
// import, so set them and defer the imports under test (Pattern B).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let createSubmission: typeof import('../repositories/submissions').createSubmission
let getSubmissionById: typeof import('../repositories/submissions').getSubmissionById
let deleteUser: typeof import('../repositories/users').deleteUser
let makeUser: typeof import('./fixtures').makeUser
let makeCourse: typeof import('./fixtures').makeCourse
let getSubmissionsQueue: typeof import('../modules/instructor/instructor.controller').getSubmissionsQueue
let gradeSubmission: typeof import('../modules/instructor/instructor.controller').gradeSubmission
let getDashboard: typeof import('../modules/instructor/instructor.controller').getDashboard
let invokeMiddleware: typeof import('./testHttp').invokeMiddleware
let mockReq: typeof import('./testHttp').mockReq
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ createSubmission, getSubmissionById } = await import('../repositories/submissions'))
  ;({ deleteUser } = await import('../repositories/users'))
  ;({ makeUser, makeCourse } = await import('./fixtures'))
  ;({ getSubmissionsQueue, gradeSubmission, getDashboard } =
    await import('../modules/instructor/instructor.controller'))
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

// Foreign keys are real now, so instructors/students must be real user rows —
// a made-up id can no longer be enrolled or recorded as gradedBy.
async function createUser(role: 'student' | 'instructor' | 'admin' = 'instructor') {
  return makeUser({ role })
}

async function createCourseWithAssignment(instructorId: string, studentId: string) {
  return makeCourse({
    name: 'Systems Thinking',
    createdBy: instructorId,
    modules: [],
    assessments: [
      {
        kind: 'assignment',
        title: 'Reflection essay',
        order: 0,
        visibility: 'published',
        passingScore: 60,
        randomizeQuestions: false,
        randomizeAnswers: false,
        submissionLimit: 1,
        questions: [],
        attachments: [],
        rubric: [
          { title: 'Clarity', points: 6 },
          { title: 'Depth', points: 4 },
        ],
      },
    ],
    enrollments: [
      { user: instructorId, enrolledAs: 'instructor', completedItems: [] },
      { user: studentId, enrolledAs: 'student', completedItems: [] },
    ],
  })
}

describe('instructor submission grading', () => {
  it('lists only submitted/graded assignment submissions in the queue', async () => {
    const instructor = await createUser()
    const student = await createUser('student')
    const course = await createCourseWithAssignment(instructor.id, student.id)
    const assignment = course.assessments[0]!

    await createSubmission({
      course: course.id,
      courseAssessmentId: assignment.id,
      kind: 'assignment',
      student: student.id,
      status: 'in_progress',
      attemptNumber: 1,
      text: 'still writing',
      assessmentTitleSnapshot: assignment.title,
      startedAt: new Date(),
    })
    const submitted = await createSubmission({
      course: course.id,
      courseAssessmentId: assignment.id,
      kind: 'assignment',
      student: student.id,
      status: 'submitted',
      attemptNumber: 1,
      text: 'final answer',
      assessmentTitleSnapshot: assignment.title,
      startedAt: new Date(),
      submittedAt: new Date(),
    })

    const { body } = await invokeMiddleware<Array<{ id: string }>>(
      getSubmissionsQueue,
      mockReq({
        params: { courseId: course.id },
        user: { _id: instructor.id, role: instructor.role },
      })
    )

    expect(body).toHaveLength(1)
    expect(body[0]!.id).toBe(submitted.id)
  })

  it('grades a submission from rubric scores, deriving score/maxScore/passed', async () => {
    const instructor = await createUser()
    const student = await createUser('student')
    const course = await createCourseWithAssignment(instructor.id, student.id)
    const assignment = course.assessments[0]!
    const criteria = assignment.rubric

    const submission = await createSubmission({
      course: course.id,
      courseAssessmentId: assignment.id,
      kind: 'assignment',
      student: student.id,
      status: 'submitted',
      attemptNumber: 1,
      text: 'final answer',
      assessmentTitleSnapshot: assignment.title,
      startedAt: new Date(),
      submittedAt: new Date(),
    })

    const { body } = await invokeMiddleware<{
      status: string
      score: number
      maxScore: number
      passed: boolean
    }>(
      gradeSubmission,
      mockReq({
        params: { courseId: course.id, submissionId: submission.id },
        user: { _id: instructor.id, role: instructor.role },
        body: {
          rubricScores: [
            { criterionId: criteria[0]!.id, points: 5 },
            { criterionId: criteria[1]!.id, points: 4 },
          ],
          feedback: 'Solid work.',
        },
      })
    )

    expect(body.status).toBe('graded')
    expect(body.score).toBe(9)
    expect(body.maxScore).toBe(10)
    expect(body.passed).toBe(true)
  })

  it('rejects grading from an instructor who does not manage the course', async () => {
    const owner = await createUser()
    const outsider = await createUser()
    const student = await createUser('student')
    const course = await createCourseWithAssignment(owner.id, student.id)
    const assignment = course.assessments[0]!

    const submission = await createSubmission({
      course: course.id,
      courseAssessmentId: assignment.id,
      kind: 'assignment',
      student: student.id,
      status: 'submitted',
      attemptNumber: 1,
      assessmentTitleSnapshot: assignment.title,
      startedAt: new Date(),
      submittedAt: new Date(),
    })

    const { next } = await invokeMiddleware(
      gradeSubmission,
      mockReq({
        params: { courseId: course.id, submissionId: submission.id },
        user: { _id: outsider.id, role: outsider.role },
        body: {},
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
  })

  it('rejects a direct score override that exceeds the assessment maxScore', async () => {
    const instructor = await createUser()
    const student = await createUser('student')
    const course = await createCourseWithAssignment(instructor.id, student.id)
    const assignment = course.assessments[0]! // rubric totals 10 points

    const submission = await createSubmission({
      course: course.id,
      courseAssessmentId: assignment.id,
      kind: 'assignment',
      student: student.id,
      status: 'submitted',
      attemptNumber: 1,
      assessmentTitleSnapshot: assignment.title,
      startedAt: new Date(),
      submittedAt: new Date(),
    })

    const { next } = await invokeMiddleware(
      gradeSubmission,
      mockReq({
        params: { courseId: course.id, submissionId: submission.id },
        user: { _id: instructor.id, role: instructor.role },
        body: { score: 500 },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 400 })
    expect((await getSubmissionById(submission.id))!.status).toBe('submitted')
  })

  it('rejects a rubric entry that exceeds its own criterion maximum', async () => {
    const instructor = await createUser()
    const student = await createUser('student')
    const course = await createCourseWithAssignment(instructor.id, student.id)
    const assignment = course.assessments[0]!
    const criteria = assignment.rubric // Clarity: 6, Depth: 4

    const submission = await createSubmission({
      course: course.id,
      courseAssessmentId: assignment.id,
      kind: 'assignment',
      student: student.id,
      status: 'submitted',
      attemptNumber: 1,
      assessmentTitleSnapshot: assignment.title,
      startedAt: new Date(),
      submittedAt: new Date(),
    })

    const { next } = await invokeMiddleware(
      gradeSubmission,
      mockReq({
        params: { courseId: course.id, submissionId: submission.id },
        user: { _id: instructor.id, role: instructor.role },
        body: {
          rubricScores: [
            { criterionId: criteria[0]!.id, points: 60 },
            { criterionId: criteria[1]!.id, points: 4 },
          ],
        },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 400 })
  })
})

describe('getDashboard', () => {
  it('omits (rather than crashes on) an enrolled student whose account was since deleted', async () => {
    const instructor = await createUser()
    const activeStudent = await makeUser({ name: 'Active Student', role: 'student' })
    const deletedStudent = await makeUser({ name: 'Deleted Student', role: 'student' })

    const course = await makeCourse({
      name: 'Systems Thinking',
      createdBy: instructor.id,
      modules: [],
      enrollments: [
        { user: instructor.id, enrolledAs: 'instructor', completedItems: [] },
        { user: deletedStudent.id, enrolledAs: 'student', completedItems: [] },
        { user: activeStudent.id, enrolledAs: 'student', completedItems: [] },
      ],
    })

    // Simulates auth.controller.ts#deleteMe removing the user row. Under
    // Postgres the enrollment's foreign key cascades with it (the stale
    // reference the Mongo version had to tolerate cannot be stored), so the
    // dashboard must simply omit that student rather than crash.
    await deleteUser(deletedStudent.id)

    const { body } = await invokeMiddleware<{ students: Array<{ id: string }> }>(
      getDashboard,
      mockReq({ user: { _id: instructor.id, role: instructor.role } })
    )

    expect(body.students.map((s) => s.id)).toEqual([activeStudent.id])
    void course
  })
})

describe('instructor workspace round trip', () => {
  it('resaves a real database draft and optional nested curriculum without SQL nulls', async () => {
    const instructor = await createUser()
    const user = { _id: instructor.id, role: instructor.role }
    const { createDraft, getWorkspace, saveWorkspace } =
      await import('../modules/instructor/instructor.controller')
    const { courseWorkspaceSchema } = await import('../modules/instructor/instructor.validation')
    // Match the editable fields sent by web/src/services/api.ts. JSON round trip
    // models the actual HTTP wire representation (undefined is omitted).
    const editable = (workspace: Record<string, unknown>) => {
      const keys = [
        'draftVersion',
        'name',
        'subtitle',
        'description',
        'image',
        'thumbnail',
        'banner',
        'category',
        'tags',
        'language',
        'level',
        'durationMinutes',
        'prerequisites',
        'pricing',
        'seo',
        'modules',
        'assessments',
      ]
      return Object.fromEntries(keys.map((key) => [key, workspace[key]]))
    }

    const created = await invokeMiddleware<Record<string, unknown>>(
      createDraft,
      mockReq({ user, body: { name: 'Untitled course' } })
    )
    const wire = JSON.parse(JSON.stringify(created.body)) as Record<string, unknown>
    const initial = courseWorkspaceSchema.parse(editable(wire))
    expect(initial.image).toBeUndefined()
    expect(initial.seo.slug).toBeUndefined()
    const params = { courseId: String(wire.id) }

    const lesson = { title: 'Read the introduction', type: 'markdown', order: 0, content: '# Welcome' }
    const firstSave = courseWorkspaceSchema.parse({
      ...initial,
      subtitle: 'A practical lesson for beginners',
      modules: [{ title: 'Foundations', order: 0, moduleItems: [lesson] }],
      assessments: [
        {
          kind: 'quiz',
          title: 'Checkpoint',
          order: 0,
          visibility: 'draft',
          questions: [
            {
              prompt: 'Choose the right answer',
              type: 'mcq',
              options: ['A', 'B'],
              correctAnswers: ['A'],
              points: 1,
            },
          ],
        },
        {
          kind: 'assignment',
          title: 'Reflection',
          order: 1,
          visibility: 'draft',
          rubric: [{ title: 'Clarity', points: 2 }],
        },
      ],
    })
    const saved = await invokeMiddleware<Record<string, unknown>>(
      saveWorkspace,
      mockReq({ user, params, body: firstSave })
    )
    expect(saved.body.subtitle).toBe('A practical lesson for beginners')
    const read = await invokeMiddleware<Record<string, unknown>>(getWorkspace, mockReq({ user, params }))
    const readWire = JSON.parse(JSON.stringify(read.body)) as Record<string, unknown>
    const nextPayload = courseWorkspaceSchema.parse(editable(readWire))
    expect(nextPayload.modules[0]!.moduleItems[0]!.url).toBeUndefined()
    expect(nextPayload.assessments[0]!.questions[0]!.explanation).toBeUndefined()
    expect(nextPayload.assessments[1]!.dueDate).toBeUndefined()
    expect(nextPayload.assessments[1]!.rubric[0]!.description).toBeUndefined()

    const resaved = await invokeMiddleware<Record<string, unknown>>(
      saveWorkspace,
      mockReq({ user, params, body: { ...nextPayload, name: 'Systems thinking' } })
    )
    expect(resaved.body.name).toBe('Systems thinking')
    expect(resaved.body.subtitle).toBe('A practical lesson for beginners')
    expect(resaved.body.draftVersion).toBeGreaterThan(Number(wire.draftVersion))
    expect(() => courseWorkspaceSchema.parse({ ...nextPayload, image: 'invalid-url' })).toThrow()
  })
})
