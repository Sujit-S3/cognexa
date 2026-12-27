import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { Request } from 'express'
import jwt from 'jsonwebtoken'
import { invokeMiddleware } from './testHttp'

// authenticate()/optionalAuthenticate() query the users repository, which imports
// config/env.ts — env vars must exist before that first import, so set them and defer
// the imports under test (Pattern B).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

type AuthMiddleware = typeof import('../middleware/auth').authenticate

let authenticate: AuthMiddleware
let optionalAuthenticate: AuthMiddleware
let updateUser: typeof import('../repositories/users').updateUser
let makeUser: typeof import('./fixtures').makeUser
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ authenticate, optionalAuthenticate } = await import('../middleware/auth'))
  ;({ updateUser } = await import('../repositories/users'))
  ;({ makeUser } = await import('./fixtures'))
  ;({ connectTestDb, disconnectTestDb, clearTestDb } = await import('./testDb'))
  await connectTestDb()
})

afterEach(async () => {
  await clearTestDb()
})

afterAll(async () => {
  await disconnectTestDb()
})

function mockReq(token?: string): Request {
  return { get: (name: string) => (name.toLowerCase() === 'authorization' ? token : undefined) } as Request
}

function signAccessToken(userId: string, overrides: Record<string, unknown> = {}): string {
  return jwt.sign({ sub: userId.toString(), type: 'access', ...overrides }, process.env.SECRET_KEY!, {
    expiresIn: '15m',
  })
}

async function createActiveUser(overrides: Record<string, unknown> = {}) {
  return makeUser({
    name: 'Test Learner',
    password: 'correct horse battery staple',
    ...overrides,
  } as Parameters<typeof makeUser>[0])
}

describe('authenticate', () => {
  it('rejects a request with no bearer token', async () => {
    const { res, next } = await invokeMiddleware(authenticate, mockReq())

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('rejects a malformed token instead of throwing', async () => {
    const { res } = await invokeMiddleware(authenticate, mockReq('Bearer not-a-real-jwt'))

    expect(res.status).toHaveBeenCalledWith(401)
  })

  it('accepts a valid token for an active user and attaches req.user', async () => {
    const user = await createActiveUser()
    const { req, next } = await invokeMiddleware(authenticate, mockReq(`Bearer ${signAccessToken(user._id)}`))

    expect(next).toHaveBeenCalledWith()
    expect(req.user?._id.toString()).toBe(user._id.toString())
  })

  it('rejects a token for a deactivated user', async () => {
    const user = await createActiveUser({ isActive: false })
    const { res, next } = await invokeMiddleware(authenticate, mockReq(`Bearer ${signAccessToken(user._id)}`))

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('rejects a token that was explicitly invalidated (e.g. on logout)', async () => {
    const user = await createActiveUser()
    const signed = signAccessToken(user._id)
    await updateUser(user._id, { invalidatedTokens: [signed] })

    const { res, next } = await invokeMiddleware(authenticate, mockReq(`Bearer ${signed}`))

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('rejects a token issued before the password was last changed', async () => {
    const user = await createActiveUser()
    // Sign as if issued one hour ago, then simulate a password change happening after that.
    const staleToken = signAccessToken(user._id, { iat: Math.floor(Date.now() / 1000) - 3_600 })
    await updateUser(user._id, { password: 'a completely different passphrase' })

    const { res, next } = await invokeMiddleware(authenticate, mockReq(`Bearer ${staleToken}`))

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })
})

describe('optionalAuthenticate', () => {
  it('proceeds anonymously when no token is present', async () => {
    const { req, next } = await invokeMiddleware(optionalAuthenticate, mockReq())

    expect(next).toHaveBeenCalledWith()
    expect(req.user).toBeUndefined()
  })

  it('attaches req.user when a valid token is present', async () => {
    const user = await createActiveUser()
    const { req, next } = await invokeMiddleware(
      optionalAuthenticate,
      mockReq(`Bearer ${signAccessToken(user._id)}`)
    )

    expect(next).toHaveBeenCalledWith()
    expect(req.user?._id.toString()).toBe(user._id.toString())
  })

  it('rejects an invalid token rather than silently proceeding anonymously', async () => {
    const { res, next } = await invokeMiddleware(optionalAuthenticate, mockReq('Bearer garbage'))

    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })
})
