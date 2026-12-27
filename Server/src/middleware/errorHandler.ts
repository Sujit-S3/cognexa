import { NextFunction, Request, Response } from 'express'
import { isDuplicateKeyError } from '../db/client'
import { ZodError } from 'zod'
import { AppError } from '../utils/AppError'
import { logger } from '../config/logger'
import { isProduction } from '../config/env'

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({ error: `Route ${req.method} ${req.originalUrl} not found`, requestId: req.id })
}

function isValidationError(err: unknown): err is Error {
  return Boolean(err) && typeof err === 'object' && (err as { name?: string }).name === 'ValidationError'
}

function isInvalidUuidError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const candidate = err as { code?: string; cause?: unknown }
  return candidate.code === '22P02' || isInvalidUuidError(candidate.cause)
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(422).json({ error: 'Validation failed', details: err.flatten(), requestId: req.id })
    return
  }

  if (isValidationError(err)) {
    res.status(422).json({ error: 'Validation failed', details: err.message, requestId: req.id })
    return
  }

  if (isInvalidUuidError(err)) {
    res.status(400).json({ error: 'Invalid identifier', requestId: req.id })
    return
  }

  // express.json()'s body-size limit throws a raw-body PayloadTooLargeError (status 413, no
  // AppError/ZodError wrapping) — without this branch it fell through to the generic 500 below,
  // logging every oversized request (routine client/bot behavior, not a server failure) as an
  // "Unhandled error" and returning the wrong status code.
  if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.too.large') {
    res.status(413).json({ error: 'Request payload is too large', requestId: req.id })
    return
  }

  // Malformed JSON throws body-parser's SyntaxError, which also fell through to the generic 500
  // below — and that branch's `message` also echoes a snippet of the raw request body back to the
  // client outside production, an unnecessary reflection of attacker-controlled input.
  if (err && typeof err === 'object' && (err as { type?: string }).type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Request body is not valid JSON', requestId: req.id })
    return
  }

  if (isDuplicateKeyError(err)) {
    res.status(409).json({ error: 'A record with these values already exists', requestId: req.id })
    return
  }

  if (err instanceof AppError) {
    if (err.statusCode >= 500) logger.error({ err }, err.message)
    res.status(err.statusCode).json({ error: err.message, details: err.details, requestId: req.id })
    return
  }

  logger.error({ err, path: req.originalUrl }, 'Unhandled error')
  const message = err instanceof Error ? err.message : 'Internal server error'
  res.status(500).json({ error: isProduction ? 'Internal server error' : message, requestId: req.id })
}
