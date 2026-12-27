import { Request, Response } from 'express'
import {
  getAchievementByCertificateCode,
  getAchievementById,
  listAchievementsForUser,
} from '../../repositories/misc'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { renderCertificatePdf } from '../../services/certificate.service'

export const getMyAchievements = asyncHandler(async (req: Request, res: Response) => {
  const achievements = await listAchievementsForUser(req.user!.id)
  res.json(achievements)
})

export const downloadCertificatePdf = asyncHandler(async (req: Request, res: Response) => {
  const { achievementId } = req.params
  if (!achievementId) throw new AppError(400, 'Missing certificate id')

  const achievement = await getAchievementById(achievementId)
  if (!achievement) throw new AppError(404, 'Certificate not found')

  // The learner/course reference is null if either was since deleted (foreign keys are
  // SET NULL precisely so this row survives) — a certificate must stay downloadable
  // indefinitely (see verifyCertificate's rationale), so a deleted reference degrades to a
  // fallback label instead of a 500. A deleted-user certificate can only still be downloaded
  // by an admin, since there's no learner left to own it.
  const learner = achievement.user && typeof achievement.user === 'object' ? achievement.user : null
  const isOwner = learner != null && learner._id === req.user!.id
  if (!isOwner && req.user!.role !== 'admin') {
    throw new AppError(403, 'You cannot download this certificate')
  }

  const course = achievement.course && typeof achievement.course === 'object' ? achievement.course : null

  res.set({
    'content-type': 'application/pdf',
    'content-disposition': `inline; filename="certificate-${achievement.id}.pdf"`,
    'cache-control': 'private, no-store',
  })

  renderCertificatePdf({
    learnerName: learner?.name ?? 'Former learner',
    courseName: course?.name ?? 'Deleted course',
    gradeLetter: achievement.gradeLetter,
    finishedAt: achievement.finishedAt,
    verificationCode: achievement.certificate ?? '',
  }).pipe(res)
})

// Public, unauthenticated — a certificate's completion claim is meant to be verifiable by anyone
// holding the code, the same way a paper certificate's authenticity can be checked.
export const verifyCertificate = asyncHandler(async (req: Request, res: Response) => {
  const achievement = req.params.code ? await getAchievementByCertificateCode(req.params.code) : null

  if (!achievement) {
    res.status(404).json({ valid: false })
    return
  }

  // The learner/course reference is null if either was since deleted — this endpoint's whole
  // point is staying verifiable indefinitely, so degrade to a fallback label instead of a 500
  // for the same reason as downloadCertificatePdf above.
  const learner = achievement.user && typeof achievement.user === 'object' ? achievement.user : null
  const course = achievement.course && typeof achievement.course === 'object' ? achievement.course : null

  res.json({
    valid: true,
    learnerName: learner?.name ?? 'Former learner',
    courseName: course?.name ?? 'Deleted course',
    gradeLetter: achievement.gradeLetter,
    score: achievement.score,
    finishedAt: achievement.finishedAt,
  })
})
