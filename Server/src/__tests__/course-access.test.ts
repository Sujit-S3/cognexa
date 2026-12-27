import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { CourseRecord, EnrollmentRecord } from '../domain/types'
import { assertSelfEnrollmentOpen, canModerateCourse } from '../utils/courseAccess'

const userId = randomUUID()

function enrollment(enrolledAs: EnrollmentRecord['enrolledAs']): EnrollmentRecord {
  const id = randomUUID()
  return {
    id,
    _id: id,
    user: userId,
    enrolledAs,
    completedItems: [],
    createdAt: new Date(),
  }
}

function course(
  status: CourseRecord['status'],
  enrollments: EnrollmentRecord[] = []
): Pick<CourseRecord, 'enrollments' | 'status'> {
  return { status, enrollments }
}

describe('course enrollment access', () => {
  it('allows self-enrollment in a published course', () => {
    expect(() => assertSelfEnrollmentOpen(course('published'), userId, 'student')).not.toThrow()
  })

  it('rejects student self-enrollment in an unpublished course', () => {
    expect(() => assertSelfEnrollmentOpen(course('draft'), userId, 'student')).toThrow(
      'You do not have permission'
    )
  })

  it('does not grant moderation from a global instructor role alone', () => {
    const anotherInstructorsCourse = course('published', [enrollment('student')])

    expect(canModerateCourse(anotherInstructorsCourse, userId, 'instructor')).toBe(false)
    expect(canModerateCourse(anotherInstructorsCourse, userId, 'admin')).toBe(true)
  })
})
