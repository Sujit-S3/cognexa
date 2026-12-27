import { isDuplicateKeyError } from '../db/client'
import { computeCourseProgress } from '../domain/courseLogic'
import type { CourseRecord } from '../domain/types'
import { createAchievement, findAchievement } from '../repositories/misc'
import { listGradedSubmissions } from '../repositories/submissions'
import { generateCertificateCode } from './certificate.service'
import { createNotification } from './notification.service'
import { logger } from '../config/logger'

function gradeLetterFor(percent: number): string {
  if (percent < 60) return 'F'
  if (percent < 67) return 'D'
  if (percent < 76) return 'C'
  if (percent < 89) return 'B'
  return 'A'
}

// Idempotent: checks for an existing Achievement first, and only issues one once every required
// lesson is complete and every published assessment has at least one passing graded submission.
// Called from the two places completion signals originate — lectures.controller.ts#markComplete
// (module-item completion) and the quiz/assignment grading paths in assessments.controller.ts and
// instructor.controller.ts — so it naturally fires exactly when the last requirement is met,
// regardless of which kind of requirement that happened to be.
export async function evaluateCourseCompletion(course: CourseRecord, userId: string): Promise<void> {
  const existing = await findAchievement(course.id, userId)
  if (existing) return

  const progress = computeCourseProgress(course, userId)
  if (!progress) return
  // A course with zero module items has nothing to complete — that requirement is trivially
  // satisfied, not blocking. Only bail here when there ARE items and some remain incomplete.
  if (progress.totalCount > 0 && progress.completedCount < progress.totalCount) return

  const publishedAssessments = course.assessments.filter(
    (assessment) => assessment.visibility === 'published'
  )

  const submissions = await listGradedSubmissions(course.id, userId)

  if (publishedAssessments.length > 0) {
    const passedByAssessment = new Map<string, boolean>()
    for (const submission of submissions) {
      const key = submission.courseAssessmentId
      passedByAssessment.set(key, Boolean(passedByAssessment.get(key)) || Boolean(submission.passed))
    }
    const allPassed = publishedAssessments.every((assessment) => passedByAssessment.get(assessment.id))
    if (!allPassed) return
  }

  // One percent per ASSESSMENT (its best graded attempt), not one per submission — an assessment
  // that allows retries (submissionLimit > 1) can have multiple graded attempts for the same
  // learner, and averaging every attempt (including earlier failed ones) understated the
  // certificate's score/grade relative to what the learner actually demonstrated.
  const bestPercentByAssessment = new Map<string, number>()
  for (const submission of submissions) {
    if ((submission.maxScore ?? 0) <= 0) continue
    const key = submission.courseAssessmentId
    const percent = ((submission.score ?? 0) / (submission.maxScore ?? 1)) * 100
    const existingBest = bestPercentByAssessment.get(key)
    if (existingBest === undefined || percent > existingBest) {
      bestPercentByAssessment.set(key, percent)
    }
  }
  const percentages = Array.from(bestPercentByAssessment.values())
  const averagePercent = percentages.length
    ? Math.round(percentages.reduce((sum, value) => sum + value, 0) / percentages.length)
    : 100

  // The partial unique index on (course_id, user_id) makes double-issue
  // impossible even if two completion signals race; a duplicate insert is
  // treated as "already issued" below.
  let achievement
  try {
    achievement = await createAchievement({
      user: userId,
      course: course.id,
      score: `${averagePercent}%`,
      gradeLetter: gradeLetterFor(averagePercent),
      finishedAt: new Date(),
      certificate: generateCertificateCode(),
    })
  } catch (error) {
    if (isDuplicateKeyError(error)) return
    throw error
  }

  await createNotification({
    user: userId,
    type: 'certificate_issued',
    title: 'Certificate earned',
    body: `You've completed "${course.name}" and earned a certificate.`,
    link: `/certificates/verify/${achievement.certificate}`,
  }).catch((error) => logger.error({ error }, 'Failed to create certificate-issued notification'))
}
