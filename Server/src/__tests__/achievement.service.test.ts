import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'

process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let getCourseById: typeof import('../repositories/courses').getCourseById
let markItemComplete: typeof import('../repositories/courses').markItemComplete
let findAchievement: typeof import('../repositories/misc').findAchievement
let listAchievementsForUser: typeof import('../repositories/misc').listAchievementsForUser
let listNotifications: typeof import('../repositories/misc').listNotifications
let createSubmission: typeof import('../repositories/submissions').createSubmission
let makeUser: typeof import('./fixtures').makeUser
let makeCourse: typeof import('./fixtures').makeCourse
let evaluateCourseCompletion: typeof import('../services/achievement.service').evaluateCourseCompletion
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ getCourseById, markItemComplete } = await import('../repositories/courses'))
  ;({ findAchievement, listAchievementsForUser, listNotifications } = await import('../repositories/misc'))
  ;({ createSubmission } = await import('../repositories/submissions'))
  ;({ makeUser, makeCourse } = await import('./fixtures'))
  ;({ evaluateCourseCompletion } = await import('../services/achievement.service'))
  ;({ connectTestDb, disconnectTestDb, clearTestDb } = await import('./testDb'))
  await connectTestDb()
})

afterEach(async () => {
  await clearTestDb()
})

afterAll(async () => {
  await disconnectTestDb()
})

async function createCourse(studentId: string) {
  return makeCourse({
    name: 'Systems Thinking',
    createdBy: randomUUID(),
    modules: [
      {
        title: 'Module 1',
        order: 0,
        moduleItems: [
          { title: 'Lesson 1', type: 'markdown', order: 0, content: 'x', isPreview: false },
          { title: 'Lesson 2', type: 'markdown', order: 1, content: 'y', isPreview: false },
        ],
      },
    ],
    assessments: [
      {
        kind: 'quiz',
        title: 'Checkpoint',
        order: 0,
        visibility: 'published',
        passingScore: 70,
        randomizeQuestions: false,
        randomizeAnswers: false,
        submissionLimit: 2,
        questions: [{ prompt: 'x', type: 'mcq', options: ['a', 'b'], correctAnswers: ['a'], points: 1 }],
        attachments: [],
        rubric: [],
      },
    ],
    enrollments: [{ user: studentId, enrolledAs: 'student', completedItems: [] }],
  })
}

// Completion is a row per (enrollment, item) now, not an array on the course
// document — mark each lesson through the repository and re-read the course so
// evaluateCourseCompletion sees the persisted progress.
async function completeAllLessons(course: Awaited<ReturnType<typeof createCourse>>, studentId: string) {
  for (const item of course.modules[0]!.moduleItems) {
    await markItemComplete(course.id, studentId, item.id)
  }
  return (await getCourseById(course.id))!
}

async function achievementsFor(courseId: string, studentId: string) {
  const achievements = await listAchievementsForUser(studentId)
  return achievements.filter(
    (achievement) =>
      typeof achievement.course === 'object' &&
      achievement.course !== null &&
      achievement.course.id === courseId
  )
}

describe('evaluateCourseCompletion', () => {
  it('does not issue an achievement while lessons remain incomplete', async () => {
    const student = (await makeUser())._id
    const course = await createCourse(student)

    await evaluateCourseCompletion(course, student)

    expect(await achievementsFor(course._id, student)).toHaveLength(0)
  })

  it('does not issue an achievement while a published assessment is unpassed', async () => {
    const student = (await makeUser())._id
    const course = await createCourse(student)
    const completedCourse = await completeAllLessons(course, student)

    await evaluateCourseCompletion(completedCourse, student)

    expect(await achievementsFor(course._id, student)).toHaveLength(0)
  })

  it('issues exactly one achievement with a certificate code once every requirement is met', async () => {
    const student = (await makeUser())._id
    const course = await createCourse(student)
    const completedCourse = await completeAllLessons(course, student)

    await createSubmission({
      course: course._id,
      courseAssessmentId: course.assessments[0]!._id,
      kind: 'quiz',
      student,
      status: 'graded',
      attemptNumber: 1,
      score: 1,
      maxScore: 1,
      passed: true,
      startedAt: new Date(),
      submittedAt: new Date(),
      assessmentTitleSnapshot: 'Checkpoint',
    })

    await evaluateCourseCompletion(completedCourse, student)

    const achievements = await achievementsFor(course._id, student)
    expect(achievements).toHaveLength(1)
    expect(achievements[0]!.certificate).toMatch(/^CGX-/)
    expect(achievements[0]!.gradeLetter).toBe('A')

    const notifications = (await listNotifications(student)).filter(
      (notification) => notification.type === 'certificate_issued'
    )
    expect(notifications).toHaveLength(1)
  })

  it('scores the certificate from the best graded attempt per assessment, not an average of every attempt', async () => {
    const student = (await makeUser())._id
    const course = await createCourse(student)
    const completedCourse = await completeAllLessons(course, student)

    // Attempt 1: failed (20%). Attempt 2: passed (95%). Only the best attempt should count
    // toward the certificate's score/grade — averaging both would understate it (58% -> 'F')
    // even though the learner's actual (and only passing) result was 95% (-> 'A').
    await createSubmission({
      course: course._id,
      courseAssessmentId: course.assessments[0]!._id,
      kind: 'quiz',
      student,
      status: 'graded',
      attemptNumber: 1,
      score: 20,
      maxScore: 100,
      passed: false,
      startedAt: new Date(),
      submittedAt: new Date(),
      assessmentTitleSnapshot: 'Checkpoint',
    })
    await createSubmission({
      course: course._id,
      courseAssessmentId: course.assessments[0]!._id,
      kind: 'quiz',
      student,
      status: 'graded',
      attemptNumber: 2,
      score: 95,
      maxScore: 100,
      passed: true,
      startedAt: new Date(),
      submittedAt: new Date(),
      assessmentTitleSnapshot: 'Checkpoint',
    })

    await evaluateCourseCompletion(completedCourse, student)

    const achievement = await findAchievement(course._id, student)
    expect(achievement).not.toBeNull()
    expect(achievement!.score).toBe('95%')
    expect(achievement!.gradeLetter).toBe('A')
  })

  it('is idempotent — re-evaluating an already-achieved course does not create a second record', async () => {
    const student = (await makeUser())._id
    const course = await createCourse(student)
    const completedCourse = await completeAllLessons(course, student)
    await createSubmission({
      course: course._id,
      courseAssessmentId: course.assessments[0]!._id,
      kind: 'quiz',
      student,
      status: 'graded',
      attemptNumber: 1,
      score: 1,
      maxScore: 1,
      passed: true,
      startedAt: new Date(),
      submittedAt: new Date(),
      assessmentTitleSnapshot: 'Checkpoint',
    })

    await evaluateCourseCompletion(completedCourse, student)
    await evaluateCourseCompletion(completedCourse, student)

    expect(await achievementsFor(course._id, student)).toHaveLength(1)
  })
})
