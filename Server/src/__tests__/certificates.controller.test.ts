import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'

// The controller imports config/env.ts transitively — env vars must exist before that first
// import, so set them and defer the imports under test (Pattern B).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let deleteCourseRecord: typeof import('../repositories/courses').deleteCourse
let createAchievementRecord: typeof import('../repositories/misc').createAchievement
let deleteUser: typeof import('../repositories/users').deleteUser
let updateUser: typeof import('../repositories/users').updateUser
let makeUser: typeof import('./fixtures').makeUser
let makeCourse: typeof import('./fixtures').makeCourse
let certificates: typeof import('../modules/certificates/certificates.controller')
let invokeMiddleware: typeof import('./testHttp').invokeMiddleware
let mockReq: typeof import('./testHttp').mockReq
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ deleteCourse: deleteCourseRecord } = await import('../repositories/courses'))
  ;({ createAchievement: createAchievementRecord } = await import('../repositories/misc'))
  ;({ deleteUser, updateUser } = await import('../repositories/users'))
  ;({ makeUser, makeCourse } = await import('./fixtures'))
  certificates = await import('../modules/certificates/certificates.controller')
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

async function createLearner() {
  return makeUser({ name: 'Nora Learner', role: 'student' })
}

async function createCourse() {
  return makeCourse({ name: 'Systems Thinking', createdBy: randomUUID(), status: 'published' })
}

async function createAchievement(userId: string, courseId: string) {
  return createAchievementRecord({
    user: userId,
    course: courseId,
    score: '95%',
    gradeLetter: 'A',
    finishedAt: new Date('2026-01-01'),
    certificate: 'CGX-TEST-000001',
  })
}

// Foreign keys are SET NULL on delete, so a "deleted learner" certificate is
// a real learner removed after the certificate was issued.
async function createAchievementForDeletedLearner(courseId: string) {
  const deletedLearner = await createLearner()
  const achievement = await createAchievement(deletedLearner._id, courseId)
  await deleteUser(deletedLearner._id)
  return achievement
}

describe('verifyCertificate', () => {
  it('returns the certificate details for a valid code', async () => {
    const learner = await createLearner()
    const course = await createCourse()
    await createAchievement(learner._id, course._id)

    const { body } = await invokeMiddleware<{ valid: boolean; learnerName: string; courseName: string }>(
      certificates.verifyCertificate,
      mockReq({ params: { code: 'CGX-TEST-000001' } })
    )
    expect(body).toMatchObject({ valid: true, learnerName: 'Nora Learner', courseName: 'Systems Thinking' })
  })

  it('returns valid:false for an unknown code instead of a 500', async () => {
    const { res } = await invokeMiddleware(
      certificates.verifyCertificate,
      mockReq({ params: { code: 'CGX-DOES-NOTEXIST' } })
    )
    expect(res.status).toHaveBeenCalledWith(404)
    expect(res.json).toHaveBeenCalledWith({ valid: false })
  })

  it('falls back to a placeholder name instead of crashing when the learner account was deleted', async () => {
    const course = await createCourse()
    await createAchievementForDeletedLearner(course._id)

    const { body } = await invokeMiddleware<{ valid: boolean; learnerName: string }>(
      certificates.verifyCertificate,
      mockReq({ params: { code: 'CGX-TEST-000001' } })
    )
    expect(body.valid).toBe(true)
    expect(body.learnerName).toBe('Former learner')
  })

  it('falls back to a placeholder name instead of crashing when the course was deleted', async () => {
    const learner = await createLearner()
    const deletedCourse = await createCourse()
    await createAchievement(learner._id, deletedCourse._id)
    await deleteCourseRecord(deletedCourse.id)

    const { body } = await invokeMiddleware<{ valid: boolean; courseName: string }>(
      certificates.verifyCertificate,
      mockReq({ params: { code: 'CGX-TEST-000001' } })
    )
    expect(body.valid).toBe(true)
    expect(body.courseName).toBe('Deleted course')
  })
})

describe('downloadCertificatePdf', () => {
  it('streams a PDF to the owning learner', async () => {
    const learner = await createLearner()
    const course = await createCourse()
    const achievement = await createAchievement(learner._id, course._id)

    const { res } = await invokeMiddleware(
      certificates.downloadCertificatePdf,
      mockReq({
        params: { achievementId: achievement._id.toString() },
        user: { _id: learner._id, role: learner.role },
      })
    )
    expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'content-type': 'application/pdf' }))
  })

  it('rejects a learner who does not own the certificate', async () => {
    const owner = await createLearner()
    const intruder = await createLearner()
    const course = await createCourse()
    const achievement = await createAchievement(owner._id, course._id)

    const { next } = await invokeMiddleware(
      certificates.downloadCertificatePdf,
      mockReq({
        params: { achievementId: achievement._id.toString() },
        user: { _id: intruder._id, role: intruder.role },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
  })

  it('lets an admin download even when the owning learner account was since deleted', async () => {
    const admin = await createLearner()
    await updateUser(admin._id, { role: 'admin' })
    const course = await createCourse()
    const achievement = await createAchievementForDeletedLearner(course._id)

    const { res } = await invokeMiddleware(
      certificates.downloadCertificatePdf,
      mockReq({
        params: { achievementId: achievement._id.toString() },
        user: { _id: admin._id, role: 'admin' },
      })
    )
    expect(res.set).toHaveBeenCalledWith(expect.objectContaining({ 'content-type': 'application/pdf' }))
  })

  it('rejects a non-admin, non-owner when the owning learner account was since deleted', async () => {
    const intruder = await createLearner()
    const course = await createCourse()
    const achievement = await createAchievementForDeletedLearner(course._id)

    const { next } = await invokeMiddleware(
      certificates.downloadCertificatePdf,
      mockReq({
        params: { achievementId: achievement._id.toString() },
        user: { _id: intruder._id, role: intruder.role },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
  })
})
