import { Request, Response } from 'express'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { assertCourseRole, canModerateCourse, getEnrollment } from '../../utils/courseAccess'
import {
  computeCourseProgress,
  getCourseVideos,
  getModuleItem as findModuleItem,
  YOUTUBE_ID_REGEX,
} from '../../domain/courseLogic'
import type { CourseRecord } from '../../domain/types'
import { getCourseById, markItemComplete, touchLastAccessed } from '../../repositories/courses'
import {
  addComment,
  deleteComment as deleteCommentRecord,
  getComment,
  getCommentThread,
} from '../../repositories/misc'
import { evaluateCourseCompletion } from '../../services/achievement.service'

async function requireCourseMember(req: Request): Promise<CourseRecord> {
  const course = req.params.courseId ? await getCourseById(req.params.courseId) : null
  if (!course) throw new AppError(404, 'Course not found')
  assertCourseRole(course, req.user!.id, req.user!.role, ['student', 'instructor', 'admin'])
  return course
}

export const getAllVideos = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourseMember(req)
  res.json(getCourseVideos(course))
})

// Playback detail for a single module item (any lesson type, not just video — this module
// predates and now outgrows its "lectures" name). Enrolled members only; instructors/admins can
// preview content they manage even without a per-course enrollment.
export const getModuleItem = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourseMember(req)
  const { moduleItemId } = req.params
  if (!moduleItemId) throw new AppError(400, 'Missing module item id')
  const item = findModuleItem(course, moduleItemId)
  if (!item) throw new AppError(404, 'Module item not found')

  const enrollment = getEnrollment(course, req.user!.id)
  const completed = enrollment?.completedItems.includes(item.id) ?? false

  if (enrollment) {
    await touchLastAccessed(course.id, req.user!.id, item.id)
  }

  const videoId = item.type === 'youtube' && item.url ? YOUTUBE_ID_REGEX.exec(item.url)?.[1] : undefined

  res.json({ ...item, completed, videoId })
})

// Idempotent: the (enrollment, item) primary key never duplicates or races under concurrent
// completion requests, and progress is always recomputed server-side afterward rather than
// trusted from the client.
export const markComplete = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourseMember(req)
  const { moduleItemId } = req.params
  if (!moduleItemId) throw new AppError(400, 'Missing module item id')
  const item = findModuleItem(course, moduleItemId)
  if (!item) throw new AppError(404, 'Module item not found')

  const enrollment = getEnrollment(course, req.user!.id)
  if (!enrollment) throw new AppError(409, 'Progress tracking requires an enrollment on this course')

  await markItemComplete(course.id, req.user!.id, item.id)

  const updated = await getCourseById(course.id)
  if (!updated) throw new AppError(404, 'Course not found')
  await evaluateCourseCompletion(updated, req.user!.id)
  res.json(computeCourseProgress(updated, req.user!.id))
})

export const getAllComments = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourseMember(req)
  const thread = await getCommentThread(course.id, req.params.moduleItemId!)
  res.json(thread ?? {})
})

export const createComment = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourseMember(req)
  const { moduleItemId } = req.params
  const { comment } = req.body
  if (!comment) throw new AppError(400, 'missing comment')
  if (!moduleItemId || !findModuleItem(course, moduleItemId)) {
    throw new AppError(404, 'Module item not found')
  }

  // One row per comment — no thread document to race over, so concurrent
  // first-comments on the same lesson simply both land.
  const thread = await addComment(course.id, moduleItemId, req.user!.id, comment)

  res.json(thread)
})

export const deleteComment = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourseMember(req)
  const { moduleItemId, commentId } = req.params
  if (!commentId) throw new AppError(400, 'Missing comment id')
  if (!moduleItemId) throw new AppError(400, 'Missing module item id')

  const comment = await getComment(moduleItemId, commentId)
  if (!comment) throw new AppError(404, 'Comment not found')

  // Only the comment's author (or an instructor/admin) may delete it.
  if (comment.user !== req.user!.id && !canModerateCourse(course, req.user!.id, req.user!.role)) {
    throw new AppError(403, 'You cannot delete this comment')
  }

  const thread = await deleteCommentRecord(course.id, moduleItemId, commentId)

  res.json(thread)
})
