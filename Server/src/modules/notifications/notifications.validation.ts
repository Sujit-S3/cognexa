import { z } from 'zod'

const objectId = z
  .string()
  .regex(
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-f\d]{24})$/i,
    'Invalid identifier'
  )

export const notificationParamsSchema = z.object({ notificationId: objectId }).strict()
