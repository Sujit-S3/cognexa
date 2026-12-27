import { Request, Response } from 'express'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { assertCourseRole, getEnrollment } from '../../utils/courseAccess'
import { requireParam } from '../../utils/httpParams'
import type { CourseModuleRecord, CourseRecord } from '../../domain/types'
import {
  addCourseModule,
  deleteCourseModule,
  getCourseById,
  updateCourseModule,
} from '../../repositories/courses'

function canViewProtectedCurriculum(course: CourseRecord | null, req: Request) {
  if (!course || !req.user) return false
  return req.user.role === 'admin' || Boolean(getEnrollment(course, req.user.id))
}

function publicModule(courseModule: CourseModuleRecord): Record<string, unknown> {
  return {
    ...courseModule,
    moduleItems: courseModule.moduleItems.map(
      ({ url: _url, content: _content, asset: _asset, ...item }) => item
    ),
  }
}

async function requireCourse(courseId: string | undefined): Promise<CourseRecord> {
  const course = courseId ? await getCourseById(courseId) : null
  if (!course) throw new AppError(404, 'Course not found')
  return course
}

export const getAllModules = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  const canViewFull = canViewProtectedCurriculum(course, req)
  if (course.status !== 'published' && !canViewFull) throw new AppError(404, 'Course not found')

  res
    .set('cache-control', canViewFull ? 'private, no-store' : 'public, max-age=60')
    .json(canViewFull ? { modules: course.modules } : { modules: course.modules.map(publicModule) })
})

export const getOneModule = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  const result = course.modules.find((courseModule) => courseModule.id === requireParam(req, 'id'))
  if (!result) throw new AppError(404, 'Module not found')
  const canViewFull = canViewProtectedCurriculum(course, req)
  if (course.status !== 'published' && !canViewFull) throw new AppError(404, 'Course not found')
  res
    .set('cache-control', canViewFull ? 'private, no-store' : 'public, max-age=60')
    .json(canViewFull ? result : publicModule(result))
})

export const createModule = asyncHandler(async (req: Request, res: Response) => {
  if (!req.body.title) throw new AppError(400, 'missing Module title')

  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const updatedCourse = await addCourseModule(course.id, {
    title: req.body.title,
    description: req.body.description,
  })

  res.json({ modules: updatedCourse!.modules })
})

export const updateModule = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const moduleId = requireParam(req, 'id')
  if (!course.modules.some((courseModule) => courseModule.id === moduleId)) {
    throw new AppError(404, 'Module not found')
  }

  await updateCourseModule(course.id, moduleId, {
    ...(req.body.title !== undefined ? { title: req.body.title } : {}),
    ...(req.body.description !== undefined ? { description: req.body.description } : {}),
    ...(req.body.order !== undefined ? { order: req.body.order } : {}),
  })
  const result = await requireCourse(course.id)

  res.json({ modules: result.modules })
})

export const deleteModule = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const moduleId = requireParam(req, 'id')
  if (!course.modules.some((courseModule) => courseModule.id === moduleId)) {
    throw new AppError(404, 'Module not found')
  }

  await deleteCourseModule(course.id, moduleId)
  const result = await requireCourse(course.id)

  res.json({ modules: result.modules })
})
