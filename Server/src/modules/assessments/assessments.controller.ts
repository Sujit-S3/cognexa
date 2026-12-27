import { Request, Response } from 'express'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { assertCourseRole } from '../../utils/courseAccess'
import { isDuplicateKeyError } from '../../db/client'
import { idOf, type AssessmentSubmissionRecord, type CourseRecord } from '../../domain/types'
import { getCourseById } from '../../repositories/courses'
import {
  countFinishedAttempts,
  createSubmission,
  findInProgressAttempt,
  findLatestAttempt,
  getSubmissionById,
  updateSubmission as updateSubmissionRecord,
  type UpdateSubmissionInput,
} from '../../repositories/submissions'
import { evaluateCourseCompletion } from '../../services/achievement.service'
import { gradeQuizAttempt, maybeShuffleOptions, selectAttemptQuestions } from './assessments.grading'

// Only ever called once an attempt is graded and over — the answer key is safe to reveal at
// that point, unlike at attempt-start where presentedQuestions deliberately excludes it.
function buildAnswerKey(course: CourseRecord, courseAssessmentId: string) {
  const assessment = course.assessments.find((entry) => entry.id === courseAssessmentId)
  if (!assessment) return []
  return assessment.questions.map((question) => ({
    questionId: question.id,
    correctAnswers: question.correctAnswers,
    explanation: question.explanation,
  }))
}

async function requireOwnedSubmission(req: Request): Promise<AssessmentSubmissionRecord> {
  const submission = req.params.submissionId ? await getSubmissionById(req.params.submissionId) : null
  if (!submission) throw new AppError(404, 'Submission not found')
  if (idOf(submission.student) !== req.user!.id) {
    throw new AppError(403, "You cannot access another learner's submission")
  }
  return submission
}

function draftFields(submission: AssessmentSubmissionRecord, body: Request['body']): UpdateSubmissionInput {
  const fields: UpdateSubmissionInput = {}
  if (submission.kind === 'quiz' && body.answers) fields.answers = body.answers
  if (submission.kind === 'assignment') {
    if (body.text !== undefined) fields.text = body.text
    if (body.attachments !== undefined) fields.attachments = body.attachments
  }
  return fields
}

async function requireCourse(courseId: string | undefined): Promise<CourseRecord> {
  const course = courseId ? await getCourseById(courseId) : null
  if (!course) throw new AppError(404, 'Course not found')
  return course
}

export const getAssessmentForLearner = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['student', 'instructor', 'admin'])

  const { assessmentId } = req.params
  if (!assessmentId) throw new AppError(400, 'Missing assessment id')
  const assessment = course.assessments.find((entry) => entry.id === assessmentId)
  if (!assessment || assessment.visibility !== 'published') {
    throw new AppError(404, 'Assessment not found')
  }

  const attemptQuery = {
    course: course.id,
    courseAssessmentId: assessment.id,
    student: req.user!.id,
  }
  const [latestSubmission, attemptsUsed] = await Promise.all([
    findLatestAttempt(attemptQuery),
    countFinishedAttempts(attemptQuery),
  ])

  const { questions, ...assessmentJson } = assessment

  res.json({
    assessment: { ...assessmentJson, questionCount: questions.length },
    submission: latestSubmission,
    attemptsUsed,
    attemptsAllowed: assessment.submissionLimit,
  })
})

export const startAttempt = asyncHandler(async (req: Request, res: Response) => {
  const course = await requireCourse(req.params.courseId)
  assertCourseRole(course, req.user!.id, req.user!.role, ['student', 'instructor', 'admin'])

  const { assessmentId } = req.params
  if (!assessmentId) throw new AppError(400, 'Missing assessment id')
  const assessment = course.assessments.find((entry) => entry.id === assessmentId)
  if (!assessment || assessment.visibility !== 'published') {
    throw new AppError(404, 'Assessment not found')
  }

  const attemptQuery = {
    course: course.id,
    courseAssessmentId: assessment.id,
    student: req.user!.id,
  }

  const existingAttempt = await findInProgressAttempt(attemptQuery)
  if (existingAttempt) {
    res.json(existingAttempt)
    return
  }

  const attemptsUsed = await countFinishedAttempts(attemptQuery)
  if (attemptsUsed >= assessment.submissionLimit) {
    throw new AppError(409, 'You have used all allowed attempts for this assessment')
  }

  const base = {
    ...attemptQuery,
    kind: assessment.kind,
    status: 'in_progress' as const,
    attemptNumber: attemptsUsed + 1,
    assessmentTitleSnapshot: assessment.title,
    startedAt: new Date(),
  }

  const payload =
    assessment.kind === 'quiz'
      ? {
          ...base,
          presentedQuestions: selectAttemptQuestions(assessment.questions, {
            questionPoolSize: assessment.questionPoolSize ?? undefined,
            randomizeQuestions: assessment.randomizeQuestions,
          }).map((question) => ({
            questionId: question.id,
            prompt: question.prompt,
            type: question.type,
            options: maybeShuffleOptions(question.options, assessment.randomizeAnswers),
            points: question.points,
          })),
          answers: [],
          timeLimitExpiresAt: assessment.timeLimitMinutes
            ? new Date(Date.now() + assessment.timeLimitMinutes * 60_000)
            : undefined,
        }
      : { ...base, text: '', attachments: [] }

  try {
    const created = await createSubmission(payload)
    res.status(201).json(created)
  } catch (error) {
    // A concurrent request may have created the in-progress attempt first — the partial unique
    // index guarantees at most one exists, so surface that one instead of a raw 500.
    if (isDuplicateKeyError(error)) {
      const winner = await findInProgressAttempt(attemptQuery)
      if (winner) {
        res.json(winner)
        return
      }
    }
    throw error
  }
})

export const updateSubmission = asyncHandler(async (req: Request, res: Response) => {
  const submission = await requireOwnedSubmission(req)
  if (submission.status !== 'in_progress') {
    throw new AppError(409, 'This submission has already been submitted and can no longer be edited')
  }

  const updated = await updateSubmissionRecord(submission.id, draftFields(submission, req.body))
  res.json(updated)
})

export const submitSubmission = asyncHandler(async (req: Request, res: Response) => {
  const submission = await requireOwnedSubmission(req)
  if (submission.status !== 'in_progress') {
    res.json(submission)
    return
  }

  const fields = draftFields(submission, req.body)
  const answers = fields.answers ?? submission.answers

  const course = submission.course ? await getCourseById(submission.course) : null
  if (!course) throw new AppError(404, 'Course not found')
  const assessment = course.assessments.find((entry) => entry.id === submission.courseAssessmentId)
  if (!assessment) throw new AppError(409, 'This assessment is no longer available')

  const update: UpdateSubmissionInput = { ...fields, submittedAt: new Date() }

  if (submission.kind === 'quiz') {
    const graded = gradeQuizAttempt(
      assessment.questions,
      answers.map((answer) => ({
        questionId: answer.questionId,
        response: answer.response,
      })),
      assessment.passingScore
    )
    update.score = graded.score
    update.maxScore = graded.maxScore
    update.passed = graded.passed
    update.questionResults = graded.results
    update.status = 'graded'
    update.gradedAt = new Date()
  } else {
    update.status = 'submitted'
  }

  const updated = await updateSubmissionRecord(submission.id, update)
  if (!updated) throw new AppError(404, 'Submission not found')
  if (updated.status === 'graded') await evaluateCourseCompletion(course, req.user!.id)

  res.json({
    ...updated,
    ...(updated.status === 'graded' && updated.kind === 'quiz'
      ? { answerKey: buildAnswerKey(course, updated.courseAssessmentId) }
      : {}),
  })
})

export const getSubmission = asyncHandler(async (req: Request, res: Response) => {
  const submission = req.params.submissionId ? await getSubmissionById(req.params.submissionId) : null
  if (!submission) throw new AppError(404, 'Submission not found')
  const isOwner = idOf(submission.student) === req.user!.id
  const revealsAnswerKey = submission.kind === 'quiz' && submission.status === 'graded'

  let course: CourseRecord | undefined
  if (!isOwner || revealsAnswerKey) {
    course = submission.course ? ((await getCourseById(submission.course)) ?? undefined) : undefined
    if (!course) throw new AppError(404, 'Course not found')
    if (!isOwner) assertCourseRole(course, req.user!.id, req.user!.role, ['instructor', 'admin'])
  }

  res.json({
    ...submission,
    ...(course && revealsAnswerKey
      ? { answerKey: buildAnswerKey(course, submission.courseAssessmentId) }
      : {}),
  })
})
