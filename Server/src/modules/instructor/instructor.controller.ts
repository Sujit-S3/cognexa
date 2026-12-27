import { Request, Response } from 'express'
import { isDuplicateKeyError } from '../../db/client'
import type { CourseRecord, CourseStatus, EnrollmentRole } from '../../domain/types'
import { idOf } from '../../domain/types'
import {
  createCourse,
  DraftVersionConflict,
  getCourseById,
  listManagedCourses,
  saveCourseWorkspace,
  transitionCourseStatus,
} from '../../repositories/courses'
import { listCompletionPairs } from '../../repositories/misc'
import {
  countPendingSubmissions,
  getSubmissionById,
  listAssignmentQueue,
  listRecentSubmissions,
  updateSubmission,
} from '../../repositories/submissions'
import { asyncHandler } from '../../middleware/asyncHandler'
import { evaluateCourseCompletion } from '../../services/achievement.service'
import { createCloudinaryUploadSignature } from '../../services/storage/cloudinary.service'
import { AppError } from '../../utils/AppError'
import { assertCourseRole } from '../../utils/courseAccess'

const uploadRules = {
  thumbnail: { resourceType: 'image', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif'] },
  banner: { resourceType: 'image', extensions: ['jpg', 'jpeg', 'png', 'webp', 'avif'] },
  'lesson-video': { resourceType: 'video', extensions: ['mp4', 'webm', 'mov'] },
  'lesson-file': { resourceType: 'raw', extensions: ['pdf'] },
  'assignment-file': {
    resourceType: 'raw',
    extensions: ['pdf', 'doc', 'docx', 'csv', 'txt', 'zip', 'jpg', 'jpeg', 'png', 'webp'],
  },
  'assignment-submission': {
    resourceType: 'raw',
    extensions: ['pdf', 'doc', 'docx', 'csv', 'txt', 'zip', 'jpg', 'jpeg', 'png', 'webp'],
  },
} as const

export function validateUploadIntent(
  purpose: keyof typeof uploadRules,
  resourceType: 'image' | 'video' | 'raw',
  originalName: string
): void {
  const rule = uploadRules[purpose]
  const extension = originalName.split('.').pop()?.toLowerCase()
  if (
    rule.resourceType !== resourceType ||
    !extension ||
    !(rule.extensions as readonly string[]).includes(extension)
  ) {
    throw new AppError(422, 'The selected file type is not allowed for this course asset')
  }
}

type PublishInspectableCourse = Pick<
  CourseRecord,
  | 'name'
  | 'description'
  | 'thumbnail'
  | 'category'
  | 'tags'
  | 'language'
  | 'pricing'
  | 'seo'
  | 'modules'
  | 'assessments'
>

export function collectPublishIssues(course: PublishInspectableCourse): string[] {
  const issues: string[] = []

  if (!course.name.trim() || course.name.trim().toLowerCase() === 'untitled course') {
    issues.push('Add a course title')
  }
  if (!course.description || course.description.trim().length < 40) {
    issues.push('Add a course description of at least 40 characters')
  }
  if (!course.thumbnail?.url) issues.push('Upload a course thumbnail')
  if (!course.category?.trim()) issues.push('Choose a category')
  if (!course.tags.length) issues.push('Add at least one tag')
  if (!course.language.trim()) issues.push('Choose a language')
  if (course.pricing.model === 'paid' && course.pricing.amount <= 0) {
    issues.push('Set a positive price for the paid course')
  }
  if (!course.seo.title?.trim()) issues.push('Add an SEO title')
  if (!course.seo.description?.trim()) issues.push('Add an SEO description')
  if (!course.seo.slug?.trim()) issues.push('Add an SEO slug')
  if (!course.modules.length) issues.push('Add at least one curriculum module')

  course.modules.forEach((module, moduleIndex) => {
    if (!module.moduleItems.length) issues.push(`Add a lesson to module ${moduleIndex + 1}`)
    module.moduleItems.forEach((lesson, lessonIndex) => {
      const label = `Module ${moduleIndex + 1}, lesson ${lessonIndex + 1}`
      if (['video', 'pdf', 'file'].includes(lesson.type) && !lesson.asset?.url && !lesson.url) {
        issues.push(`${label} requires an uploaded asset`)
      }
      if (['external_url', 'youtube'].includes(lesson.type) && !lesson.url) {
        issues.push(`${label} requires a URL`)
      }
      if (['markdown', 'rich_text'].includes(lesson.type) && !lesson.content?.trim()) {
        issues.push(`${label} requires lesson content`)
      }
    })
  })

  course.assessments.forEach((assessment, assessmentIndex) => {
    const label = `${assessment.kind === 'quiz' ? 'Quiz' : 'Assignment'} ${assessmentIndex + 1}`
    if (assessment.kind === 'quiz') {
      if (!assessment.questions.length) issues.push(`${label} requires at least one question`)
      assessment.questions.forEach((question, questionIndex) => {
        if (!question.correctAnswers.length) {
          issues.push(`${label}, question ${questionIndex + 1} requires a correct answer`)
        }
        if (['mcq', 'multiple_select'].includes(question.type) && question.options.length < 2) {
          issues.push(`${label}, question ${questionIndex + 1} requires at least two options`)
        }
      })
      if (assessment.questionPoolSize && assessment.questionPoolSize > assessment.questions.length) {
        issues.push(`${label} question pool size exceeds its available questions`)
      }
    } else {
      if (!assessment.instructions?.trim()) issues.push(`${label} requires instructions`)
      if (!assessment.dueDate) issues.push(`${label} requires a due date`)
      if (!assessment.rubric.length) issues.push(`${label} requires at least one rubric criterion`)
    }
  })

  return issues
}

function serializeWorkspace(course: CourseRecord) {
  // SQL NULL represents an unset optional field. The workspace update schema and
  // client contract use absent optional fields, not null; return a round-trip-safe DTO.
  return {
    id: course.id,
    name: course.name,
    subtitle: course.subtitle ?? undefined,
    description: course.description ?? undefined,
    image: course.image ?? undefined,
    thumbnail: course.thumbnail ?? undefined,
    banner: course.banner ?? undefined,
    category: course.category ?? undefined,
    tags: course.tags,
    language: course.language,
    level: course.level,
    durationMinutes: course.durationMinutes ?? undefined,
    prerequisites: course.prerequisites,
    pricing: course.pricing,
    seo: {
      title: course.seo.title ?? undefined,
      description: course.seo.description ?? undefined,
      slug: course.seo.slug ?? undefined,
    },
    modules: course.modules.map((module) => ({
      ...module,
      description: module.description ?? undefined,
      moduleItems: module.moduleItems.map((item) => ({
        ...item,
        description: item.description ?? undefined,
        url: item.url ?? undefined,
        content: item.content ?? undefined,
        durationMinutes: item.durationMinutes ?? undefined,
        asset: item.asset ?? undefined,
      })),
    })),
    assessments: course.assessments.map((assessment) => ({
      ...assessment,
      instructions: assessment.instructions ?? undefined,
      timeLimitMinutes: assessment.timeLimitMinutes ?? undefined,
      questionPoolSize: assessment.questionPoolSize ?? undefined,
      dueDate: assessment.dueDate ?? undefined,
      questions: assessment.questions.map((question) => ({
        ...question,
        explanation: question.explanation ?? undefined,
        pool: question.pool ?? undefined,
      })),
      rubric: assessment.rubric.map((criterion) => ({
        ...criterion,
        description: criterion.description ?? undefined,
      })),
    })),
    status: course.status,
    reviewNotes: course.reviewNotes ?? undefined,
    reviewSubmittedAt: course.reviewSubmittedAt ?? undefined,
    publishedAt: course.publishedAt ?? undefined,
    draftVersion: course.draftVersion,
    createdAt: course.createdAt,
    updatedAt: course.updatedAt,
  }
}

function summarizeCourse(course: CourseRecord, completionCount = 0) {
  const students = course.enrollments.filter((entry) => entry.enrolledAs === 'student')
  const lessonCount = course.modules.reduce((total, module) => total + module.moduleItems.length, 0)

  return {
    id: course.id,
    name: course.name,
    description: course.description,
    image: course.image,
    thumbnail: course.thumbnail,
    banner: course.banner,
    backgroundColor: course.backgroundColor,
    category: course.category,
    tags: course.tags,
    language: course.language,
    level: course.level,
    durationMinutes: course.durationMinutes,
    pricing: course.pricing,
    status: course.status,
    updatedAt: course.updatedAt,
    analytics: {
      studentCount: students.length,
      lessonCount,
      assessmentCount: course.assessments.length,
      completionCount,
      completionRate: students.length ? Math.round((completionCount / students.length) * 100) : 0,
    },
  }
}

export const getDashboard = asyncHandler(async (req: Request, res: Response) => {
  const courses = await listManagedCourses(req.user!.id, req.user!.role)

  const courseIds = courses.map((course) => course.id)
  const [completionGroups, recentSubmissions, pendingSubmissions] = courseIds.length
    ? await Promise.all([
        listCompletionPairs(courseIds),
        listRecentSubmissions(courseIds, 10),
        // Quizzes auto-grade synchronously and never rest at 'submitted', so this count is
        // naturally just assignments awaiting manual grading.
        countPendingSubmissions(courseIds),
      ])
    : [[], [], 0]

  const completedEnrollmentKeys = new Set(completionGroups.map((group) => `${group.course}:${group.user}`))
  const completionByCourse = new Map<string, number>()
  completionGroups.forEach((group) => {
    completionByCourse.set(group.course, (completionByCourse.get(group.course) ?? 0) + 1)
  })
  const courseSummaries = courses.map((course) =>
    summarizeCourse(course, completionByCourse.get(course.id) ?? 0)
  )
  const students = courses.flatMap((course) =>
    course.enrollments
      // entry.user is null when that account was since self-deleted — skip it rather than
      // crash the whole dashboard on one orphaned enrollment.
      .filter((entry) => entry.enrolledAs === 'student' && entry.user != null)
      .map((entry) => {
        const user = entry.user as {
          _id: string
          name: string
          email?: string
          photo?: string
          lastSeenAt?: Date
        }
        return {
          id: user._id,
          name: user.name,
          email: user.email,
          photo: user.photo,
          lastSeenAt: user.lastSeenAt,
          enrolledAt: entry.createdAt,
          course: { id: course.id, name: course.name },
          completed: completedEnrollmentKeys.has(`${course.id}:${user._id}`),
        }
      })
  )

  const totalStudents = courseSummaries.reduce((total, course) => total + course.analytics.studentCount, 0)
  const totalCompletions = courseSummaries.reduce(
    (total, course) => total + course.analytics.completionCount,
    0
  )

  res.set('cache-control', 'private, no-store').json({
    summary: {
      courseCount: courseSummaries.length,
      publishedCourseCount: courseSummaries.filter((course) => course.status === 'published').length,
      totalStudents,
      pendingSubmissions,
      completionRate: totalStudents ? Math.round((totalCompletions / totalStudents) * 100) : 0,
      revenue: null,
      revenueCurrency: 'USD',
      revenueStatus: 'not_configured',
    },
    courses: courseSummaries,
    students,
    recentActivity: recentSubmissions.map((submission) => {
      const student = submission.student && typeof submission.student === 'object' ? submission.student : null
      return {
        id: submission.id,
        kind: 'submission',
        studentName: student?.name ?? 'Learner',
        assessmentTitle: submission.assessmentTitleSnapshot,
        assessmentType: submission.kind,
        occurredAt: submission.submittedAt,
        courseId: submission.course,
      }
    }),
    topCourses: [...courseSummaries]
      .sort((left, right) => {
        if (right.analytics.completionRate !== left.analytics.completionRate) {
          return right.analytics.completionRate - left.analytics.completionRate
        }
        return right.analytics.studentCount - left.analytics.studentCount
      })
      .slice(0, 5)
      .map((course) => ({
        id: course.id,
        name: course.name,
        status: course.status,
        ...course.analytics,
      })),
  })
})

async function requireCourse(courseId: string | undefined): Promise<CourseRecord> {
  const course = courseId ? await getCourseById(courseId) : null
  if (!course) throw new AppError(404, 'Course not found')
  return course
}

export const createDraft = asyncHandler(async (req: Request, res: Response) => {
  const course = await createCourse({
    name: req.body.name,
    description: '',
    createdBy: req.user!.id,
    lastEditedBy: req.user!.id,
    status: 'draft',
    tags: [],
    prerequisites: [],
    modules: [],
    assessments: [],
    pricing: { model: 'free', amount: 0, currency: 'USD' },
    seo: {},
    enrollments: [{ user: req.user!.id, enrolledAs: req.user!.role === 'admin' ? 'admin' : 'instructor' }],
  })

  res.status(201).json(serializeWorkspace(course))
})

export const getWorkspace = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])
  res.set('cache-control', 'private, no-store').json(serializeWorkspace(course))
})

export const saveWorkspace = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const { draftVersion, ...workspace } = req.body
  let updated: CourseRecord | null
  try {
    updated = await saveCourseWorkspace(course.id, workspace, draftVersion, req.user!.id)
  } catch (error) {
    if (error instanceof DraftVersionConflict) {
      throw new AppError(409, 'This draft was updated in another session', {
        latestVersion: error.latestVersion,
      })
    }
    // A slug another course already owns surfaces as a unique violation.
    if (isDuplicateKeyError(error)) {
      throw new AppError(409, 'A record with these values already exists')
    }
    throw error
  }
  if (!updated) throw new AppError(404, 'Course not found')

  res.set('cache-control', 'private, no-store').json(serializeWorkspace(updated))
})

const allowedTransitions: Record<CourseStatus, CourseStatus[]> = {
  draft: ['review', 'archived'],
  review: ['draft', 'published', 'archived'],
  published: ['draft', 'archived'],
  archived: ['draft'],
}

export const transitionStatus = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const nextStatus = req.body.status as CourseStatus
  if (nextStatus === course.status) {
    res.json(serializeWorkspace(course))
    return
  }
  if (!allowedTransitions[course.status].includes(nextStatus)) {
    throw new AppError(409, `Cannot move a course from ${course.status} to ${nextStatus}`)
  }

  if (['review', 'published'].includes(nextStatus)) {
    const issues = collectPublishIssues(course)
    if (issues.length) throw new AppError(422, 'Course is not ready for review or publishing', { issues })
  }

  const updated = await transitionCourseStatus(course.id, {
    status: nextStatus,
    reviewNotes: req.body.reviewNotes,
    lastEditedBy: req.user!.id,
    ...(nextStatus === 'review' ? { reviewSubmittedAt: new Date() } : {}),
    ...(nextStatus === 'published' ? { publishedAt: new Date(), publishAssessments: true } : {}),
  })
  if (!updated) throw new AppError(404, 'Course not found')

  res.json(serializeWorkspace(updated))
})

export const createUploadSignature = asyncHandler(async (req: Request, res: Response) => {
  validateUploadIntent(req.body.purpose, req.body.resourceType, req.body.originalName)
  const course = await requireCourse(req.body.courseId)
  // Instructor-authoring purposes require course ownership; a learner's own assignment
  // submission only requires enrollment — the route itself no longer restricts by global role.
  const allowedRoles: EnrollmentRole[] =
    req.body.purpose === 'assignment-submission'
      ? ['student', 'instructor', 'admin']
      : ['instructor', 'admin']
  assertCourseRole(course, req.user!.id, req.user!.role, allowedRoles)

  res.set('cache-control', 'no-store').json(
    createCloudinaryUploadSignature({
      courseId: course.id,
      purpose: req.body.purpose,
      resourceType: req.body.resourceType,
    })
  )
})

// Quizzes auto-grade at submit time and never appear here — this queue is assignments only,
// the one kind that needs a human to look at it.
export const getSubmissionsQueue = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  const submissions = await listAssignmentQueue(course.id)

  res.json(submissions)
})

export const gradeSubmission = asyncHandler(async (req: Request, res: Response) => {
  const submission = req.params.submissionId ? await getSubmissionById(req.params.submissionId) : null
  if (!submission) throw new AppError(404, 'Submission not found')
  const course = submission.course ? await getCourseById(submission.course) : null
  if (!course) throw new AppError(404, 'Course not found')
  assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])

  if (submission.kind !== 'assignment') {
    throw new AppError(409, 'Only assignment submissions are graded manually')
  }
  if (submission.status === 'in_progress') {
    throw new AppError(409, 'This submission has not been submitted yet')
  }

  const assessment = course.assessments.find((entry) => entry.id === submission.courseAssessmentId)
  const maxScore = assessment?.rubric.reduce((sum, criterion) => sum + criterion.points, 0)

  let rubricScores = submission.rubricScores
  if (req.body.rubricScores) {
    if (assessment) {
      const criteriaById = new Map(assessment.rubric.map((criterion) => [criterion.id, criterion]))
      for (const entry of req.body.rubricScores as Array<{ criterionId: string; points: number }>) {
        const criterion = criteriaById.get(entry.criterionId)
        if (criterion && entry.points > criterion.points) {
          throw new AppError(400, `Score for "${criterion.title}" cannot exceed ${criterion.points} points`)
        }
      }
    }
    rubricScores = req.body.rubricScores
  }
  const score: number =
    req.body.score !== undefined ? req.body.score : rubricScores.reduce((sum, entry) => sum + entry.points, 0)

  // Neither the direct `score` override nor a rubricScores total is otherwise bounded by the
  // assessment's own maxScore — an instructor-submitted grade could exceed 100%, which then feeds
  // achievement.service.ts's certificate percent computation with a nonsensical value.
  if (maxScore !== undefined && score > maxScore) {
    throw new AppError(400, `Score cannot exceed the assessment's maximum of ${maxScore} points`)
  }

  const updated = await updateSubmission(submission.id, {
    rubricScores,
    score,
    maxScore: maxScore ?? null,
    ...(req.body.feedback !== undefined ? { feedback: req.body.feedback } : {}),
    passed: assessment && maxScore ? (score / maxScore) * 100 >= assessment.passingScore : null,
    status: 'graded',
    gradedBy: req.user!.id,
    gradedAt: new Date(),
  })
  if (!updated) throw new AppError(404, 'Submission not found')
  const studentId = idOf(updated.student)
  if (studentId) await evaluateCourseCompletion(course, studentId)
  res.json(updated)
})
