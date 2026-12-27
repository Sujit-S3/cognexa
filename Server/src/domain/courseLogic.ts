import { DateTime } from 'luxon'
import {
  idOf,
  type CourseProgress,
  type CourseRecord,
  type EnrollmentRecord,
  type EnrollmentRole,
  type ModuleItemRecord,
  type ModuleItemType,
} from './types'

export const YOUTUBE_ID_REGEX =
  /https?:\/\/(?:[0-9A-Z-]+\.)?(?:youtu\.be\/|youtube(?:-nocookie)?\.com\S*?[^\w\s-])([\w-]{11})(?=[^\w-]|$)(?![?=&+%\w.-]*(?:['"][^<>]*>|<\/a>))[?=&+%\w.-]*/i

export function getEnrollment(
  course: Pick<CourseRecord, 'enrollments'>,
  userId: string
): EnrollmentRecord | undefined {
  return course.enrollments.find((entry) => idOf(entry.user) === userId)
}

export function resolveEnrollmentPrivilege(
  course: Pick<CourseRecord, 'createdBy'>,
  userId: string,
  role: string
): EnrollmentRole {
  if (role === 'admin') return 'admin'
  if (idOf(course.createdBy) === userId) return 'instructor'
  return 'student'
}

export function getModuleItem(
  course: Pick<CourseRecord, 'modules'>,
  itemId: string
): ModuleItemRecord | null {
  for (const courseModule of course.modules) {
    const item = courseModule.moduleItems.find((entry) => entry.id === itemId)
    if (item) return item
  }
  return null
}

export interface CourseVideo {
  id: string
  title: string
  url: string
  type: ModuleItemType
  videoId: string | undefined
}

export function getCourseVideos(course: Pick<CourseRecord, 'modules'>): CourseVideo[] {
  const videos = course.modules.flatMap((courseModule) =>
    courseModule.moduleItems.filter((item) => ['video', 'youtube'].includes(item.type) && Boolean(item.url))
  )
  return videos.map((video) => {
    const match = video.url ? YOUTUBE_ID_REGEX.exec(video.url) : null
    return {
      id: video.id,
      title: video.title,
      url: video.url ?? '',
      type: video.type,
      videoId: match?.[1],
    }
  })
}

// Percent is always derived from the learner's own enrollment record, never
// trusted from the client.
export function computeCourseProgress(
  course: Pick<CourseRecord, 'modules' | 'enrollments'>,
  userId: string
): CourseProgress | null {
  const enrollment = getEnrollment(course, userId)
  if (!enrollment) return null

  const totalCount = course.modules.reduce((sum, courseModule) => sum + courseModule.moduleItems.length, 0)
  const completedIds = new Set(enrollment.completedItems)
  const completedCount = course.modules.reduce(
    (sum, courseModule) => sum + courseModule.moduleItems.filter((item) => completedIds.has(item.id)).length,
    0
  )

  return {
    completedCount,
    totalCount,
    percent: totalCount === 0 ? 0 : Math.round((completedCount / totalCount) * 100),
    completedItems: enrollment.completedItems,
    lastAccessedItemId: enrollment.lastAccessedItemId,
    lastAccessedAt: enrollment.lastAccessedAt,
  }
}

export interface CourseDeadline {
  title: string
  deadline: Date
  kind: 'quiz' | 'assignment'
  assessmentId: string
  course: { name: string; id: string }
}

export function getCourseDeadlines(
  course: Pick<CourseRecord, 'id' | 'name' | 'assessments'>
): CourseDeadline[] {
  return course.assessments
    .filter((assessment) => assessment.visibility === 'published' && assessment.dueDate)
    .map((assessment) => ({
      title: assessment.title,
      deadline: assessment.dueDate as Date,
      kind: assessment.kind,
      assessmentId: assessment.id,
      course: { name: course.name, id: course.id },
    }))
}

export function formatCalendar(
  deadlines: Array<{ deadline: Date; [key: string]: unknown }>
): Record<string, Record<string, Record<string, unknown[]>>> {
  const result: Record<string, Record<string, Record<string, unknown[]>>> = {}
  deadlines.forEach((item) => {
    const date = DateTime.fromJSDate(item.deadline)
    const year = `${date.year}`
    const month = `${date.month}`
    const day = `${date.day}`
    result[year] ??= {}
    result[year][month] ??= {}
    result[year][month][day] = (result[year][month][day] ?? []).concat([item])
  })
  return result
}
