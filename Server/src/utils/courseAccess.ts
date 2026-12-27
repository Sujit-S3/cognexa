import { getEnrollment } from '../domain/courseLogic'
import type { CourseRecord, EnrollmentRole } from '../domain/types'
import { AppError } from './AppError'

export { getEnrollment }

// Throws 403 unless the user is a global admin or holds one of `allowed` roles on this specific course.
export function assertCourseRole(
  course: Pick<CourseRecord, 'enrollments'>,
  userId: string,
  globalRole: string,
  allowed: EnrollmentRole[]
): void {
  if (globalRole === 'admin') return

  const enrollment = getEnrollment(course, userId)
  if (!enrollment || !allowed.includes(enrollment.enrolledAs)) {
    throw new AppError(403, 'You do not have permission to perform this action on this course')
  }
}

export function assertSelfEnrollmentOpen(
  course: Pick<CourseRecord, 'enrollments' | 'status'>,
  userId: string,
  globalRole: string
): void {
  if (course.status === 'published') return
  assertCourseRole(course, userId, globalRole, ['instructor', 'admin'])
}

export function canModerateCourse(
  course: Pick<CourseRecord, 'enrollments'>,
  userId: string,
  globalRole: string
): boolean {
  if (globalRole === 'admin') return true
  const enrollment = getEnrollment(course, userId)
  return ['instructor', 'admin'].includes(enrollment?.enrolledAs ?? '')
}
