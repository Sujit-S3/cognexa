import crypto from 'crypto'
import { Request, Response } from 'express'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { sendPasswordResetEmail, sendWelcomeEmail } from '../../services/email.service'
import { requireParam } from '../../utils/httpParams'
import {
  clearRefreshCookie,
  currentRefreshToken,
  hashRefreshToken,
  hasRefreshCookie,
  issueSession,
  revokeCurrentSession,
  rotateSession,
} from '../../services/session.service'
import {
  createUser,
  deleteUser,
  findByCredentials,
  findUserByEmail,
  findUserByResetToken,
  generateAuthToken,
  updateUser,
} from '../../repositories/users'
import { deleteOwnedSession, deleteSessionsForUser, listActiveSessions } from '../../repositories/sessions'

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

export const sessionStatus = asyncHandler(async (req: Request, res: Response) => {
  res.set('cache-control', 'no-store').json({ hasSession: hasRefreshCookie(req) })
})

export const register = asyncHandler(async (req: Request, res: Response) => {
  const { passwordConfirm: _passwordConfirm, ...body } = req.body
  const user = await createUser({ ...body, code: Date.now() })
  const token = await issueSession(req, res, user)

  sendWelcomeEmail(user.email, user.name).catch(() => undefined)

  res.status(201).json({ user, token })
})

export const login = asyncHandler(async (req: Request, res: Response) => {
  try {
    const user = await findByCredentials(req.body.email, req.body.password)
    const token = await issueSession(req, res, user)
    res.json({ user, token })
  } catch {
    // Same message for "no such user" and "wrong password" — don't leak which one it was.
    throw new AppError(401, 'Invalid email or password')
  }
})

export const refresh = asyncHandler(async (req: Request, res: Response) => {
  const session = await rotateSession(req, res)
  res.json(session)
})

export const logout = asyncHandler(async (req: Request, res: Response) => {
  await revokeCurrentSession(req, res)
  res.json({ message: 'Logged out' })
})

export const logoutAll = asyncHandler(async (req: Request, res: Response) => {
  await deleteSessionsForUser(req.user!.id)
  clearRefreshCookie(res)
  res.json({ message: 'Signed out on all devices' })
})

export const listSessions = asyncHandler(async (req: Request, res: Response) => {
  const currentToken = currentRefreshToken(req)
  const currentHash = currentToken ? hashRefreshToken(currentToken) : undefined
  const sessions = await listActiveSessions(req.user!.id)

  res.json(
    sessions.map((session) => ({
      id: session.id,
      userAgent: session.userAgent,
      lastSeenAt: session.lastSeenAt,
      expiresAt: session.expiresAt,
      current: Boolean(currentHash && session.tokenHash === currentHash),
    }))
  )
})

export const revokeSession = asyncHandler(async (req: Request, res: Response) => {
  const session = await deleteOwnedSession(requireParam(req, 'sessionId'), req.user!.id)
  if (!session) throw new AppError(404, 'Session not found')

  const currentToken = currentRefreshToken(req)
  if (currentToken && session.tokenHash === hashRefreshToken(currentToken)) clearRefreshCookie(res)
  res.status(204).send()
})

export const recoverPassword = asyncHandler(async (req: Request, res: Response) => {
  const user = await findUserByEmail(req.body.email)

  // Respond identically whether or not the account exists — avoids user-enumeration.
  if (user) {
    const plainResetToken = crypto.randomBytes(32).toString('hex')
    await updateUser(user.id, {
      passwordResetToken: hashToken(plainResetToken),
      passwordResetValidity: new Date(Date.now() + 15 * 60 * 1000),
    })
    sendPasswordResetEmail(user.email, plainResetToken).catch(() => undefined)
  }

  res.json({ message: 'If that email exists, a password reset link has been sent.' })
})

export const verifyResetToken = asyncHandler(async (req: Request, res: Response) => {
  const user = await findUserByResetToken(hashToken(requireParam(req, 'token')))
  if (!user) throw new AppError(400, 'Password reset token is invalid or has expired')
  res.json({ valid: true })
})

export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  const user = await findUserByResetToken(hashToken(requireParam(req, 'token')))
  if (!user) throw new AppError(400, 'Password reset token is invalid or has expired')

  await updateUser(user.id, {
    password: req.body.password,
    passwordResetToken: null,
    passwordResetValidity: null,
  })
  await deleteSessionsForUser(user.id)
  clearRefreshCookie(res)

  res.json({ message: 'Your password has been updated.' })
})

export const getMe = asyncHandler(async (req: Request, res: Response) => {
  res.json(req.user)
})

export const updateMe = asyncHandler(async (req: Request, res: Response) => {
  const passwordChanged = typeof req.body.password === 'string'
  const user = await updateUser(req.user!.id, req.body)
  if (!user) throw new AppError(404, 'User not found')
  const token = passwordChanged
    ? await (async () => {
        await deleteSessionsForUser(user.id)
        return issueSession(req, res, user)
      })()
    : generateAuthToken(user)
  res.json({ user, token })
})

export const deleteMe = asyncHandler(async (req: Request, res: Response) => {
  await deleteSessionsForUser(req.user!.id)
  // Deleting the user row cascades enrollments/memberships/notifications, so
  // no course roster keeps a dangling reference. Achievement/AuditLog history
  // survives via ON DELETE SET NULL (see certificates/admin controllers).
  await deleteUser(req.user!.id)
  clearRefreshCookie(res)
  res.json({ message: 'Account deleted' })
})
