import { Request, Response } from 'express'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { assertCourseRole } from '../../utils/courseAccess'
import { requireParam } from '../../utils/httpParams'
import type { CourseRecord } from '../../domain/types'
import {
  addModuleItem,
  deleteModuleItem as deleteModuleItemRecord,
  getCourseById,
  updateModuleItem as updateModuleItemRecord,
} from '../../repositories/courses'

// NOTE: none of these endpoints had `auth` wired in the original router at all — any anonymous
// caller could create/edit/delete course content. Now requires authentication + instructor/admin
// role on the specific course (enforced in the route layer + here).

async function requireCourse(courseId: string | undefined): Promise<CourseRecord> {
  const course = courseId ? await getCourseById(courseId) : null
  if (!course) throw new AppError(404, 'Course not found')
  return course
}

export const createModuleItem = asyncHandler(async (req: Request, res: Response) => {
  const { title, type, url, content, description, durationMinutes, isPreview, asset } = req.body
  if (!title) throw new AppError(400, 'missing module item title')
  if (!type) throw new AppError(400, 'missing module item type')

  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const moduleId = requireParam(req, 'moduleId')
  if (!course.modules.some((courseModule) => courseModule.id === moduleId)) {
    throw new AppError(404, 'Module not found')
  }

  await addModuleItem(course.id, moduleId, {
    title,
    type,
    url,
    content,
    description,
    durationMinutes,
    isPreview: Boolean(isPreview),
    asset,
  })
  const updatedCourse = await requireCourse(course.id)

  res.json({ modules: updatedCourse.modules })
})

export const updateModuleItem = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const moduleId = requireParam(req, 'moduleId')
  const targetModule = course.modules.find((courseModule) => courseModule.id === moduleId)
  if (!targetModule) throw new AppError(404, 'Module not found')

  const itemId = requireParam(req, 'id')
  if (!targetModule.moduleItems.some((item) => item.id === itemId)) {
    throw new AppError(404, 'Module item not found')
  }

  const { title, type, url, content, description, durationMinutes, isPreview, asset, order } = req.body
  await updateModuleItemRecord(moduleId, itemId, {
    ...(title !== undefined ? { title } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(content !== undefined ? { content } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(durationMinutes !== undefined ? { durationMinutes } : {}),
    ...(isPreview !== undefined ? { isPreview } : {}),
    ...(asset !== undefined ? { asset } : {}),
    ...(order !== undefined ? { order } : {}),
  })
  const updatedCourse = await requireCourse(course.id)

  res.json({ modules: updatedCourse.modules })
})

export const deleteModuleItem = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const moduleId = requireParam(req, 'moduleId')
  const targetModule = course.modules.find((courseModule) => courseModule.id === moduleId)
  if (!targetModule) throw new AppError(404, 'Module not found')

  const itemId = requireParam(req, 'id')
  if (!targetModule.moduleItems.some((item) => item.id === itemId)) {
    throw new AppError(404, 'Module item not found')
  }

  await deleteModuleItemRecord(moduleId, itemId)
  const updatedCourse = await requireCourse(course.id)

  res.json({ modules: updatedCourse.modules })
})
