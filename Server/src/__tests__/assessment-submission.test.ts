import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'

// assessments.controller.ts now calls achievement.service.ts (evaluateCourseCompletion), which
// logs through config/logger.ts -> config/env.ts — env vars must exist before that first import.
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let findInProgressAttempt: typeof import('../repositories/submissions').findInProgressAttempt
let listAchievementsForUser: typeof import('../repositories/misc').listAchievementsForUser
let makeUser: typeof import('./fixtures').makeUser
let makeCourse: typeof import('./fixtures').makeCourse
let assessments: typeof import('../modules/assessments/assessments.controller')
let invokeMiddleware: typeof import('./testHttp').invokeMiddleware
let mockReq: typeof import('./testHttp').mockReq
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ findInProgressAttempt } = await import('../repositories/submissions'))
  ;({ listAchievementsForUser } = await import('../repositories/misc'))
  ;({ makeUser, makeCourse } = await import('./fixtures'))
  assessments = await import('../modules/assessments/assessments.controller')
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

interface SubmissionBody {
  id: string
  kind: string
  status: string
  score?: number
  maxScore?: number
  passed?: boolean
  text?: string
  presentedQuestions: Array<Record<string, unknown> & { questionId: string; prompt: string }>
  questionResults: Array<{ correct: boolean }>
  answerKey?: Array<{ questionId: string; correctAnswers: string[]; explanation?: string }>
}

async function createCourseWithAssessments(studentId: string) {
  return makeCourse({
    name: 'Systems Thinking',
    createdBy: randomUUID(),
    modules: [],
    assessments: [
      {
        kind: 'quiz',
        title: 'Checkpoint quiz',
        order: 0,
        visibility: 'published',
        passingScore: 70,
        randomizeQuestions: false,
        randomizeAnswers: false,
        submissionLimit: 2,
        questions: [
          {
            prompt: '2 + 2 = ?',
            type: 'mcq',
            options: ['3', '4'],
            correctAnswers: ['4'],
            explanation: 'Basic addition.',
            points: 1,
          },
          {
            prompt: 'Capital of France?',
            type: 'fill_blank',
            options: [],
            correctAnswers: ['Paris'],
            points: 1,
          },
        ],
        attachments: [],
        rubric: [],
      },
      {
        kind: 'assignment',
        title: 'Reflection essay',
        order: 1,
        visibility: 'published',
        instructions: 'Write a short reflection.',
        dueDate: new Date(Date.now() + 86_400_000),
        passingScore: 60,
        randomizeQuestions: false,
        randomizeAnswers: false,
        submissionLimit: 1,
        questions: [],
        attachments: [],
        rubric: [{ title: 'Clarity', points: 10 }],
      },
      {
        kind: 'quiz',
        title: 'Draft quiz (unpublished)',
        order: 2,
        visibility: 'draft',
        passingScore: 70,
        randomizeQuestions: false,
        randomizeAnswers: false,
        submissionLimit: 1,
        questions: [{ prompt: 'x', type: 'mcq', options: ['a'], correctAnswers: ['a'], points: 1 }],
        attachments: [],
        rubric: [],
      },
    ],
    enrollments: [{ user: studentId, enrolledAs: 'student', completedItems: [] }],
  })
}

describe('quiz attempt lifecycle', () => {
  it('starts an attempt, freezes questions without leaking the answer key', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const quiz = course.assessments[0]!

    const { body } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })
    )

    expect(body.status).toBe('in_progress')
    expect(body.presentedQuestions).toHaveLength(2)
    body.presentedQuestions.forEach((question) => {
      expect(question).not.toHaveProperty('correctAnswers')
      expect(question).not.toHaveProperty('explanation')
    })
  })

  it('returns the same in-progress attempt on a second start call instead of creating a duplicate', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const quiz = course.assessments[0]!
    const req = () =>
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })

    const { body: first } = await invokeMiddleware<SubmissionBody>(assessments.startAttempt, req())
    const { body: second } = await invokeMiddleware<SubmissionBody>(assessments.startAttempt, req())

    // No repository count exists for all attempts; the second start returning
    // the very same attempt — and it being the stored in-progress one — is the
    // equivalent proof that no duplicate was created.
    expect(second.id).toBe(first.id)
    const inProgress = await findInProgressAttempt({
      course: course._id,
      courseAssessmentId: quiz._id,
      student: student._id,
    })
    expect(inProgress!.id).toBe(first.id)
  })

  it('auto-grades a submitted quiz correctly and records per-question results', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const quiz = course.assessments[0]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })
    )
    const mcqQuestion = started.presentedQuestions.find((q) => q.prompt.includes('2 + 2'))!
    const fillBlankQuestion = started.presentedQuestions.find((q) => q.prompt.includes('Capital'))!

    const { body: graded } = await invokeMiddleware<SubmissionBody>(
      assessments.submitSubmission,
      mockReq({
        params: { submissionId: started.id },
        user: student,
        body: {
          answers: [
            { questionId: mcqQuestion.questionId, response: ['4'] },
            { questionId: fillBlankQuestion.questionId, response: ['paris'] },
          ],
        },
      })
    )

    expect(graded.status).toBe('graded')
    expect(graded.score).toBe(2)
    expect(graded.maxScore).toBe(2)
    expect(graded.passed).toBe(true)
    expect(graded.questionResults.every((result) => result.correct)).toBe(true)
  })

  it('issues a certificate once passing this quiz finishes the course (no other requirements)', async () => {
    const student = await createUser()
    const course = await makeCourse({
      name: 'Quiz-only course',
      createdBy: randomUUID(),
      modules: [],
      assessments: [
        {
          kind: 'quiz',
          title: 'Only quiz',
          order: 0,
          visibility: 'published',
          passingScore: 70,
          randomizeQuestions: false,
          randomizeAnswers: false,
          submissionLimit: 1,
          questions: [{ prompt: 'x', type: 'mcq', options: ['a', 'b'], correctAnswers: ['a'], points: 1 }],
          attachments: [],
          rubric: [],
        },
      ],
      enrollments: [{ user: student._id, enrolledAs: 'student', completedItems: [] }],
    })
    const quiz = course.assessments[0]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })
    )
    const question = started.presentedQuestions[0]!

    await invokeMiddleware(
      assessments.submitSubmission,
      mockReq({
        params: { submissionId: started.id },
        user: student,
        body: { answers: [{ questionId: question.questionId, response: ['a'] }] },
      })
    )

    const achievements = (await listAchievementsForUser(student._id)).filter(
      (achievement) =>
        typeof achievement.course === 'object' &&
        achievement.course !== null &&
        achievement.course.id === course._id
    )
    expect(achievements).toHaveLength(1)
  })

  it('grades a wrong answer as incorrect and reflects it in the pass/fail outcome', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const quiz = course.assessments[0]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })
    )
    const mcqQuestion = started.presentedQuestions.find((q) => q.prompt.includes('2 + 2'))!

    const { body: graded } = await invokeMiddleware<SubmissionBody>(
      assessments.submitSubmission,
      mockReq({
        params: { submissionId: started.id },
        user: student,
        body: { answers: [{ questionId: mcqQuestion.questionId, response: ['3'] }] },
      })
    )

    expect(graded.score).toBe(0)
    expect(graded.passed).toBe(false)
  })

  it('reveals the answer key with explanations once a quiz submission is graded', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const quiz = course.assessments[0]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })
    )
    const mcqQuestion = started.presentedQuestions.find((q) => q.prompt.includes('2 + 2'))!

    const { body: graded } = await invokeMiddleware<SubmissionBody>(
      assessments.submitSubmission,
      mockReq({
        params: { submissionId: started.id },
        user: student,
        body: { answers: [{ questionId: mcqQuestion.questionId, response: ['3'] }] },
      })
    )

    const revealedMcq = graded.answerKey?.find(
      (entry) => entry.questionId.toString() === mcqQuestion.questionId.toString()
    )
    expect(revealedMcq).toMatchObject({ correctAnswers: ['4'], explanation: 'Basic addition.' })

    const { body: fetched } = await invokeMiddleware<SubmissionBody>(
      assessments.getSubmission,
      mockReq({ params: { submissionId: started.id }, user: student })
    )
    expect(
      fetched.answerKey?.find((entry) => entry.questionId.toString() === mcqQuestion.questionId.toString())
    ).toMatchObject({
      correctAnswers: ['4'],
    })
  })

  it('does not include an answer key while a quiz attempt is still in progress', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const quiz = course.assessments[0]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })
    )

    const { body: fetched } = await invokeMiddleware<SubmissionBody>(
      assessments.getSubmission,
      mockReq({ params: { submissionId: started.id }, user: student })
    )
    expect(fetched.answerKey).toBeUndefined()
  })

  it('rejects starting an attempt once the submission limit is used up', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const quiz = course.assessments[0]! // submissionLimit: 2

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { body: started } = await invokeMiddleware<SubmissionBody>(
        assessments.startAttempt,
        mockReq({
          params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
          user: student,
        })
      )
      await invokeMiddleware(
        assessments.submitSubmission,
        mockReq({ params: { submissionId: started.id }, user: student, body: { answers: [] } })
      )
    }

    const { next } = await invokeMiddleware(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() },
        user: student,
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 409 })
  })

  it('hides a draft (unpublished) assessment from learners', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const draftQuiz = course.assessments[2]!

    const { next } = await invokeMiddleware(
      assessments.getAssessmentForLearner,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: draftQuiz._id.toString() },
        user: student,
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 404 })
  })

  it("prevents a learner from accessing another learner's submission", async () => {
    const owner = await createUser()
    const intruder = await createUser()
    const course = await createCourseWithAssessments(owner._id)
    const quiz = course.assessments[0]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({ params: { courseId: course._id.toString(), assessmentId: quiz._id.toString() }, user: owner })
    )

    const { next } = await invokeMiddleware(
      assessments.updateSubmission,
      mockReq({ params: { submissionId: started.id }, user: intruder, body: { answers: [] } })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
  })
})

describe('assignment submission lifecycle', () => {
  it('saves a draft, submits without auto-grading, and stays gradable by an instructor', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const assignment = course.assessments[1]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: assignment._id.toString() },
        user: student,
      })
    )
    expect(started.kind).toBe('assignment')

    await invokeMiddleware(
      assessments.updateSubmission,
      mockReq({ params: { submissionId: started.id }, user: student, body: { text: 'Draft text' } })
    )

    const { body: submitted } = await invokeMiddleware<SubmissionBody>(
      assessments.submitSubmission,
      mockReq({ params: { submissionId: started.id }, user: student, body: { text: 'Final text' } })
    )
    expect(submitted.status).toBe('submitted')
    expect(submitted.text).toBe('Final text')
    // Ungraded score is SQL NULL now, surfaced as null (was absent/undefined in Mongo).
    expect(submitted.score).toBeNull()
  })

  it('rejects further edits to a submission that has already been submitted', async () => {
    const student = await createUser()
    const course = await createCourseWithAssessments(student._id)
    const assignment = course.assessments[1]!

    const { body: started } = await invokeMiddleware<SubmissionBody>(
      assessments.startAttempt,
      mockReq({
        params: { courseId: course._id.toString(), assessmentId: assignment._id.toString() },
        user: student,
      })
    )
    await invokeMiddleware(
      assessments.submitSubmission,
      mockReq({ params: { submissionId: started.id }, user: student, body: {} })
    )

    const { next } = await invokeMiddleware(
      assessments.updateSubmission,
      mockReq({ params: { submissionId: started.id }, user: student, body: { text: 'too late' } })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 409 })
  })
})
