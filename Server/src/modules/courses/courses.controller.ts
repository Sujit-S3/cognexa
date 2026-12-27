import { Request, Response } from 'express'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { assertCourseRole, assertSelfEnrollmentOpen, getEnrollment } from '../../utils/courseAccess'
import {
  computeCourseProgress,
  formatCalendar,
  getCourseDeadlines,
  resolveEnrollmentPrivilege,
} from '../../domain/courseLogic'
import type { CourseRecord } from '../../domain/types'
import {
  createCourse as createCourseRecord,
  deleteCourse as deleteCourseRecord,
  enrollAtomic,
  getCourseById,
  getCoursesByIds,
  listCoursesWithPrivilege,
  listPublishedCourses,
  populateCourseUsers,
  unenroll,
  updateCourseFields,
  updateEnrollmentRole,
} from '../../repositories/courses'
import { findUserById } from '../../repositories/users'

// Quiz questions are the assessment's sensitive content — anyone browsing the course (enrolled
// or not) can see that a quiz exists and how many questions it has, but the actual prompts stay
// behind the attempt-start endpoint, which applies pool selection and randomization before
// presenting them. An assignment's rubric/instructions are meant to be seen upfront, so those
// stay visible here.
function serializeAssessmentMetadata(assessment: Record<string, unknown> & { questions?: unknown[] }) {
  const { questions, ...rest } = assessment
  return { ...rest, questionCount: questions?.length ?? 0 }
}

function serializePublicCourse(course: CourseRecord): Record<string, unknown> {
  const result: Record<string, unknown> = { ...course }
  delete result.enrollments
  delete result.files
  result.enrolled = false
  result.modules = course.modules.map((courseModule) => ({
    ...courseModule,
    moduleItems: courseModule.moduleItems.map(
      ({ url: _url, content: _content, asset: _asset, ...item }) => item
    ),
  }))
  result.assessments = course.assessments
    .filter((assessment) => assessment.visibility === 'published')
    .map((assessment) => serializeAssessmentMetadata(assessment as unknown as Record<string, unknown>))
  return result
}

async function requireCourse(courseId: string | undefined): Promise<CourseRecord> {
  const course = courseId ? await getCourseById(courseId) : null
  if (!course) throw new AppError(404, 'Course not found')
  return course
}

export const getAllCourses = asyncHandler(async (req: Request, res: Response) => {
  const filter = req.query.filter as string | undefined
  if (!req.user) {
    const courses = await listPublishedCourses()
    await populateCourseUsers(courses, ['name', 'username', 'photo'])
    res.set('cache-control', 'public, max-age=60').json(courses.map(serializePublicCourse))
    return
  }

  const courses = await listCoursesWithPrivilege(req.user.id, req.user.role)
  const result = filter ? courses.filter((course) => course.status === filter) : courses
  res.json(result)
})

export const getOneCourse = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  await populateCourseUsers([course], ['name', 'username', 'photo'])
  if (!req.user) {
    if (course.status !== 'published') throw new AppError(404, 'Course not found')
    res.json(serializePublicCourse(course))
    return
  }

  const enrollment = getEnrollment(course, req.user.id)
  const canManage =
    req.user.role === 'admin' || ['instructor', 'admin'].includes(enrollment?.enrolledAs ?? '')
  if (canManage) {
    res.json(course)
    return
  }
  if (course.status !== 'published') throw new AppError(404, 'Course not found')
  res.json({
    ...serializePublicCourse(course),
    // serializePublicCourse hardcodes enrolled: false (correct for the anonymous/non-manager
    // public shape it's shared with) — override it here for an actual enrolled viewer, or the
    // frontend's course.enrolled-gated lesson/assessment links never become clickable even
    // though the learner really is enrolled.
    enrolled: Boolean(enrollment),
    progress: enrollment ? computeCourseProgress(course, req.user.id) : null,
  })
})

export const createCourse = asyncHandler(async (req: Request, res: Response) => {
  const { courseName, description, image } = req.body
  if (!courseName) throw new AppError(400, 'missing courseName')

  const user = req.user!
  const privilege = user.role === 'admin' ? 'admin' : 'instructor'
  await createCourseRecord({
    name: courseName,
    description: description ?? '',
    createdBy: user.id,
    lastEditedBy: user.id,
    image,
    status: 'draft',
    pricing: { model: 'free', amount: 0, currency: 'USD' },
    enrollments: [{ user: user.id, enrolledAs: privilege }],
  })

  res.status(201).json(await listCoursesWithPrivilege(user.id, user.role))
})

export const updateCourse = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const { name, description, image, status, backgroundColor } = req.body
  if (status !== undefined && !['draft', 'archived'].includes(status)) {
    throw new AppError(409, 'Use the instructor publish workflow to review or publish a course')
  }

  const updated = await updateCourseFields(course.id, {
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(image !== undefined ? { image } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(backgroundColor !== undefined ? { backgroundColor } : {}),
  })
  if (!updated) throw new AppError(404, 'Course not found')
  await populateCourseUsers([updated], ['name', 'username', 'email', 'code', 'photo'])

  res.json(updated)
})

export const deleteCourse = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  // Enrollments/curriculum cascade with the course row; achievements and
  // submission receipts survive with a null course link.
  await deleteCourseRecord(course.id)

  res.status(204).end()
})

// Certificates are issued automatically and per-learner as they complete required work (see
// achievement.service.ts), not bulk-created here — this just retires the course.
export const endCourse = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  await updateCourseFields(course.id, { status: 'archived' })

  res.status(204).end()
})

export const enroll = asyncHandler(async (req: Request, res: Response) => {
  const courseId = req.params.courseId
  const requester = req.user!
  const targetUserId = (req.body.userId as string | undefined) ?? requester.id

  const course = await requireCourse(courseId)

  if (targetUserId === requester.id) {
    assertSelfEnrollmentOpen(course, requester.id, requester.role)
  }

  // Only self-enrollment is allowed unless the requester already manages this course.
  if (targetUserId !== requester.id) {
    assertCourseRole(course, requester.id, requester.role, ['instructor', 'admin'])
  }

  const targetUser = await findUserById(targetUserId)
  if (!targetUser) throw new AppError(404, 'User not found')

  // Atomic conditional insert, not check-then-write — two concurrent enroll requests for the
  // same user (e.g. a double-clicked button) must not both pass a duplicate check and both
  // succeed. The unique (course, user) constraint decides.
  const privilege = resolveEnrollmentPrivilege(course, targetUser.id, targetUser.role)
  const updated = await enrollAtomic(course.id, targetUser.id, privilege)
  if (!updated) throw new AppError(409, 'You are already enrolled in this course')

  res.json(await listCoursesWithPrivilege(targetUserId, targetUser.role))
})

export const unEnroll = asyncHandler(async (req: Request, res: Response) => {
  const courseId = req.params.courseId
  const requester = req.user!
  const targetUserId = (req.body.userId as string | undefined) ?? requester.id

  const course = await requireCourse(courseId)

  if (targetUserId !== requester.id) {
    assertCourseRole(course, requester.id, requester.role, ['instructor', 'admin'])
  }

  const targetUser = await findUserById(targetUserId)
  if (!targetUser) throw new AppError(404, 'User not found')

  if (!getEnrollment(course, targetUser.id)) {
    throw new AppError(409, 'This user is not enrolled in this course')
  }
  await unenroll(course.id, targetUser.id)

  res.json(await listCoursesWithPrivilege(targetUserId, targetUser.role))
})

export const getEnrollments = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)

  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])
  await populateCourseUsers([course])

  res.json(course.enrollments)
})

export const updateEnrollment = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)

  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const enrollmentToUpdate = course.enrollments.find((enrollment) => enrollment.id === req.body.enrollmentId)
  if (!enrollmentToUpdate) throw new AppError(404, 'Enrollment not found')

  await updateEnrollmentRole(course.id, enrollmentToUpdate.id, req.body.enrolledAs)
  const updated = await requireCourse(course.id)
  await populateCourseUsers([updated])

  res.json(updated.enrollments)
})

export const getDeadLines = asyncHandler(async (req: Request, res: Response) => {
  const courses = await getCoursesByIds(req.user!.enrollments)
  res.json(courses.flatMap((course) => getCourseDeadlines(course)))
})

export const getDeadLinesCalendar = asyncHandler(async (req: Request, res: Response) => {
  const courses = await getCoursesByIds(req.user!.enrollments)
  res.json(formatCalendar(courses.flatMap((course) => getCourseDeadlines(course)) as never))
})

export { getEnrollment }
