import type { NotificationType } from '../db/schema'
import type { NotificationRecord } from '../domain/types'
import { createNotificationRecord } from '../repositories/misc'

export interface CreateNotificationInput {
  user: string
  type: NotificationType
  title: string
  body: string
  link?: string
}

export async function createNotification(input: CreateNotificationInput): Promise<NotificationRecord> {
  return createNotificationRecord(input)
}
