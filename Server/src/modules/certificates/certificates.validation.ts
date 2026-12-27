import { z } from 'zod'

const objectId = z
  .string()
  .regex(
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-f\d]{24})$/i,
    'Invalid identifier'
  )

export const achievementParamsSchema = z.object({ achievementId: objectId }).strict()
export const verifyCodeParamsSchema = z.object({ code: z.string().trim().min(1).max(64) }).strict()
