import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

const mocks = vi.hoisted(() => ({
  findSessionByTokenHash: vi.fn(),
  rotateSessionRecord: vi.fn(),
  findUserById: vi.fn(),
}))

vi.mock('../repositories/sessions', () => ({
  createSession: vi.fn(),
  deleteSessionById: vi.fn(),
  deleteSessionByTokenHash: vi.fn(),
  findSessionByTokenHash: mocks.findSessionByTokenHash,
  rotateSessionRecord: mocks.rotateSessionRecord,
}))

vi.mock('../repositories/users', () => ({
  findUserById: mocks.findUserById,
  generateAuthToken: vi.fn().mockReturnValue('access-token'),
}))

describe('refresh session rotation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('rejects a token consumed by a concurrent rotation', async () => {
    mocks.findSessionByTokenHash.mockResolvedValue({
      id: 'session-1',
      _id: 'session-1',
      user: 'user-1',
    })
    mocks.findUserById.mockResolvedValue({
      id: 'user-1',
      _id: 'user-1',
      isActive: true,
    })
    // The compare-and-swap update matched no row: a concurrent rotation
    // already consumed this refresh token.
    mocks.rotateSessionRecord.mockResolvedValue(null)

    const { rotateSession } = await import('../services/session.service')
    const req = {
      get: vi.fn((header: string) =>
        header === 'cookie' ? 'cognexa_refresh=shared-refresh-token' : undefined
      ),
      ip: '127.0.0.1',
    }
    const res = { append: vi.fn() }

    await expect(rotateSession(req as never, res as never)).rejects.toMatchObject({
      statusCode: 401,
      message: 'Session expired',
    })
    expect(mocks.rotateSessionRecord).toHaveBeenCalledOnce()
    expect(mocks.rotateSessionRecord.mock.calls[0]![0]).toBe('session-1')
    expect(res.append).toHaveBeenCalledWith('Set-Cookie', expect.stringContaining('cognexa_refresh=;'))
  })
})
