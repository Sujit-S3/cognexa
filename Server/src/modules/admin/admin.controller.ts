import { Request, Response } from 'express'
import type { UserRecord } from '../../domain/types'
import { listAuditLogs } from '../../repositories/misc'
import { deleteSessionsForUser } from '../../repositories/sessions'
import { findUserById, listUsers as listUserRecords, updateUser } from '../../repositories/users'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { recordAuditEvent } from '../../services/auditLog.service'

function toAdminUserView(user: UserRecord) {
  return {
    id: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    lastSeenAt: user.lastSeenAt,
  }
}

export const listUsers = asyncHandler(async (req: Request, res: Response) => {
  const { search, role, page, limit } = req.query as unknown as {
    search?: string
    role?: string
    page: number
    limit: number
  }

  const { users, total } = await listUserRecords({ search, role, page, limit })

  res.json({ users: users.map(toAdminUserView), total, page, limit })
})

export const updateUserStatus = asyncHandler(async (req: Request, res: Response) => {
  const { userId } = req.params
  // Compare case-insensitively — userIdParamsSchema accepts mixed-case ids, and a
  // case-sensitive string comparison here would let an admin bypass this guard by
  // uppercasing their own id.
  if (userId && userId.toLowerCase() === req.user!.id.toLowerCase()) {
    throw new AppError(400, 'You cannot change your own account status')
  }

  const existing = userId ? await findUserById(userId) : null
  if (!existing) throw new AppError(404, 'User not found')
  const { isActive } = req.body as { isActive: boolean }
  const user = await updateUser(existing.id, { isActive })
  if (!user) throw new AppError(404, 'User not found')

  // authenticate()/rotateSession() already re-check isActive on every request, but clearing
  // sessions here immediately revokes any refresh cookie the user is still holding, matching
  // the same defensive cleanup other account-lifecycle actions (resetPassword, deleteMe) do.
  if (!isActive) await deleteSessionsForUser(user.id)

  await recordAuditEvent({
    actor: req.user!.id,
    action: isActive ? 'user.activate' : 'user.deactivate',
    targetType: 'User',
    targetId: user.id,
  })

  res.json(toAdminUserView(user))
})

export const updateUserRole = asyncHandler(async (req: Request, res: Response) => {
  const { userId } = req.params
  // See the same case-sensitivity note in updateUserStatus above.
  if (userId && userId.toLowerCase() === req.user!.id.toLowerCase()) {
    throw new AppError(400, 'You cannot change your own account role')
  }

  const existing = userId ? await findUserById(userId) : null
  if (!existing) throw new AppError(404, 'User not found')
  const { role } = req.body as { role: UserRecord['role'] }
  const previousRole = existing.role
  const user = await updateUser(existing.id, { role })
  if (!user) throw new AppError(404, 'User not found')

  await recordAuditEvent({
    actor: req.user!.id,
    action: 'user.role_change',
    targetType: 'User',
    targetId: user.id,
    metadata: { from: previousRole, to: role },
  })

  res.json(toAdminUserView(user))
})

export const getAuditLog = asyncHandler(async (req: Request, res: Response) => {
  const { organization, page, limit } = req.query as unknown as {
    organization?: string
    page: number
    limit: number
  }

  // Platform-only by default — an admin drilling into one tenant must explicitly pass
  // ?organization=<id>, so the undifferentiated view never mixes in another tenant's activity.
  // The actor is null when that user was since deleted — the account deletion flow
  // (auth.controller.ts#deleteMe) has no reason to remove that user's historical audit trail,
  // so old entries must keep rendering instead of 500ing the whole listing.
  const { entries, total } = await listAuditLogs({ organization, page, limit })

  const view = entries.map((entry) => ({
    ...entry,
    actor: entry.actor ?? { id: null, name: 'Deleted user', email: '' },
  }))

  res.json({ entries: view, total, page, limit })
})
