import { Request, Response } from 'express'
import {
  countUnreadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../../repositories/misc'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'

export const getNotifications = asyncHandler(async (req: Request, res: Response) => {
  const notifications = await listNotifications(req.user!.id)
  res.set('cache-control', 'private, no-store').json(notifications)
})

export const getUnreadCount = asyncHandler(async (req: Request, res: Response) => {
  const count = await countUnreadNotifications(req.user!.id)
  res.set('cache-control', 'private, no-store').json({ count })
})

// Scoping the update to the caller's own user id (not just the notification id) means a learner
// can never mark — or even discover the existence of — another learner's notification.
export const markAsRead = asyncHandler(async (req: Request, res: Response) => {
  const { notificationId } = req.params
  if (!notificationId) throw new AppError(400, 'Missing notification id')

  const notification = await markNotificationRead(notificationId, req.user!.id)
  if (!notification) throw new AppError(404, 'Notification not found')
  res.json(notification)
})

export const markAllAsRead = asyncHandler(async (req: Request, res: Response) => {
  await markAllNotificationsRead(req.user!.id)
  res.status(204).end()
})
