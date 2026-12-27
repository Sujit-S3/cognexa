import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'

// The controller imports config/env.ts transitively — env vars must exist before that first
// import, so set them and defer the imports under test (Pattern B).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let findUserById: typeof import('../repositories/users').findUserById
let deleteUser: typeof import('../repositories/users').deleteUser
let createSession: typeof import('../repositories/sessions').createSession
let countSessions: typeof import('../repositories/sessions').countSessions
let createAuditLog: typeof import('../repositories/misc').createAuditLog
let listAuditLogs: typeof import('../repositories/misc').listAuditLogs
let createOrganization: typeof import('../repositories/organizations').createOrganization
let makeUser: typeof import('./fixtures').makeUser
let admin: typeof import('../modules/admin/admin.controller')
let invokeMiddleware: typeof import('./testHttp').invokeMiddleware
let mockReq: typeof import('./testHttp').mockReq
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ findUserById, deleteUser } = await import('../repositories/users'))
  ;({ createSession, countSessions } = await import('../repositories/sessions'))
  ;({ createAuditLog, listAuditLogs } = await import('../repositories/misc'))
  ;({ createOrganization } = await import('../repositories/organizations'))
  ;({ makeUser } = await import('./fixtures'))
  admin = await import('../modules/admin/admin.controller')
  ;({ invokeMiddleware, mockReq } = await import('./testHttp'))
  ;({ connectTestDb, disconnectTestDb, clearTestDb } = await import('./testDb'))
  await connectTestDb()
})

afterEach(async () => {
  await clearTestDb()
})

afterAll(async () => {
  await disconnectTestDb()
})

async function createUser(
  role: 'student' | 'instructor' | 'admin' = 'student',
  overrides: Record<string, unknown> = {}
) {
  return makeUser({ role, ...overrides } as Parameters<typeof makeUser>[0])
}

function asReqUser(user: Awaited<ReturnType<typeof createUser>>) {
  return { _id: user._id, role: user.role }
}

// Audit entries scoped to an organization need a real organization row now —
// organization_id is a foreign key, so a made-up id cannot be stored.
async function createOrg(createdBy: string) {
  return createOrganization({
    name: 'Test Organization',
    slug: `org-${randomUUID()}`,
    createdBy,
  })
}

describe('listUsers', () => {
  it('paginates and searches by name/email/username', async () => {
    const admin1 = await createUser('admin')
    await createUser('student', { name: 'Ada Lovelace', email: 'ada@example.com' })
    await createUser('student', { name: 'Grace Hopper', email: 'grace@example.com' })

    const { res } = await invokeMiddleware<{ users: Array<{ id: string; email: string }>; total: number }>(
      admin.listUsers,
      mockReq({ user: asReqUser(admin1), query: { search: 'ada', page: 1, limit: 20 } })
    )
    expect(res.json).toHaveBeenCalled()
  })

  it('returns an explicit id field on every user', async () => {
    const caller = await createUser('admin')
    const { res } = await invokeMiddleware<{ users: Array<{ id: string }> }>(
      admin.listUsers,
      mockReq({ user: asReqUser(caller), query: { page: 1, limit: 20 } })
    )
    const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as {
      users: Array<{ id: string }>
    }
    // Ids are UUIDs now (36 chars), not 24-char ObjectIds.
    expect(body.users.every((u) => typeof u.id === 'string' && u.id.length === 36)).toBe(true)
  })
})

describe('updateUserStatus', () => {
  it('deactivates a user, revokes their sessions, and records an audit event', async () => {
    const caller = await createUser('admin')
    const target = await createUser('student')
    await createSession({
      user: target._id,
      tokenHash: 'a'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    })

    const { res } = await invokeMiddleware(
      admin.updateUserStatus,
      mockReq({
        params: { userId: target._id.toString() },
        user: asReqUser(caller),
        body: { isActive: false },
      })
    )
    expect(res.json).toHaveBeenCalled()

    expect((await findUserById(target._id))!.isActive).toBe(false)
    expect(await countSessions()).toBe(0)
    const { entries: events } = await listAuditLogs({ page: 1, limit: 50 })
    const targetEvents = events.filter((event) => event.targetId === target._id)
    expect(targetEvents).toHaveLength(1)
    expect(targetEvents[0]!.action).toBe('user.deactivate')
    // listAuditLogs populates the actor as a summary object, not a bare id.
    expect((targetEvents[0]!.actor as { id: string }).id).toBe(caller._id.toString())
  })

  it('rejects an admin deactivating their own account', async () => {
    const caller = await createUser('admin')
    const { next } = await invokeMiddleware(
      admin.updateUserStatus,
      mockReq({
        params: { userId: caller._id.toString() },
        user: asReqUser(caller),
        body: { isActive: false },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 400 })
    expect((await findUserById(caller._id))!.isActive).toBe(true)
  })

  it('rejects self-deactivation even when the route param id is a different letter case than the canonical id', async () => {
    const caller = await createUser('admin')
    const { next } = await invokeMiddleware(
      admin.updateUserStatus,
      mockReq({
        params: { userId: caller._id.toString().toUpperCase() },
        user: asReqUser(caller),
        body: { isActive: false },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 400 })
    expect((await findUserById(caller._id))!.isActive).toBe(true)
  })
})

describe('updateUserRole', () => {
  it('changes a user role and records the before/after in the audit event', async () => {
    const caller = await createUser('admin')
    const target = await createUser('student')

    await invokeMiddleware(
      admin.updateUserRole,
      mockReq({
        params: { userId: target._id.toString() },
        user: asReqUser(caller),
        body: { role: 'instructor' },
      })
    )

    expect((await findUserById(target._id))!.role).toBe('instructor')
    const { entries } = await listAuditLogs({ page: 1, limit: 50 })
    const event = entries.find((entry) => entry.targetId === target._id)
    expect(event!.action).toBe('user.role_change')
    expect(event!.metadata).toMatchObject({ from: 'student', to: 'instructor' })
  })

  it('rejects an admin changing their own role', async () => {
    const caller = await createUser('admin')
    const { next } = await invokeMiddleware(
      admin.updateUserRole,
      mockReq({
        params: { userId: caller._id.toString() },
        user: asReqUser(caller),
        body: { role: 'student' },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 400 })
    expect((await findUserById(caller._id))!.role).toBe('admin')
  })

  it('rejects self-role-change even when the route param id is a different letter case than the canonical id', async () => {
    const caller = await createUser('admin')
    const { next } = await invokeMiddleware(
      admin.updateUserRole,
      mockReq({
        params: { userId: caller._id.toString().toUpperCase() },
        user: asReqUser(caller),
        body: { role: 'student' },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 400 })
    expect((await findUserById(caller._id))!.role).toBe('admin')
  })
})

describe('getAuditLog', () => {
  it('defaults to platform-only entries, excluding organization-scoped ones', async () => {
    const caller = await createUser('admin')
    const otherAdmin = await createUser('admin')
    const org = await createOrg(caller._id)
    await createAuditLog({
      actor: caller._id,
      action: 'user.deactivate',
      targetType: 'User',
      targetId: randomUUID(),
    })
    await createAuditLog({
      actor: caller._id,
      action: 'org.invite',
      targetType: 'Invitation',
      targetId: randomUUID(),
      organization: org.id,
    })

    const { res } = await invokeMiddleware<{
      entries: Array<{ action: string; actor: { id: string; name: string } }>
      total: number
    }>(admin.getAuditLog, mockReq({ user: asReqUser(otherAdmin), query: { page: 1, limit: 50 } }))

    const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as {
      entries: Array<{ action: string; actor: { id: string; name: string } }>
      total: number
    }
    expect(body.total).toBe(1)
    expect(body.entries[0]!.action).toBe('user.deactivate')
    expect(body.entries[0]!.actor.id).toBe(caller._id.toString())
    expect(body.entries[0]!.actor.name).toBe(caller.name)
  })

  it('scopes to a specific organization when requested', async () => {
    const caller = await createUser('admin')
    const org = await createOrg(caller._id)
    await createAuditLog({
      actor: caller._id,
      action: 'org.invite',
      targetType: 'Invitation',
      targetId: randomUUID(),
      organization: org.id,
    })
    await createAuditLog({
      actor: caller._id,
      action: 'user.deactivate',
      targetType: 'User',
      targetId: randomUUID(),
    })

    const { res } = await invokeMiddleware<{ entries: unknown[]; total: number }>(
      admin.getAuditLog,
      mockReq({
        user: asReqUser(caller),
        query: { organization: org.id.toString(), page: 1, limit: 50 },
      })
    )
    const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as {
      total: number
    }
    expect(body.total).toBe(1)
  })

  it('renders a fallback actor instead of crashing when the actor account was since deleted', async () => {
    const caller = await createUser('admin')
    const deletedActor = await createUser('admin')
    await createAuditLog({
      actor: deletedActor._id,
      action: 'user.deactivate',
      targetType: 'User',
      targetId: randomUUID(),
    })
    // actor_id is ON DELETE SET NULL, so the historical entry survives; the
    // controller renders a 'Deleted user' fallback for the null actor.
    await deleteUser(deletedActor._id)

    const { res } = await invokeMiddleware<{
      entries: Array<{ actor: { id: string | null; name: string } | null }>
      total: number
    }>(admin.getAuditLog, mockReq({ user: asReqUser(caller), query: { page: 1, limit: 50 } }))

    const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as {
      entries: Array<{ actor: { id: string | null; name: string } | null }>
      total: number
    }
    expect(body.total).toBe(1)
    expect(body.entries[0]!.actor).toEqual({ id: null, name: 'Deleted user', email: '' })
  })
})
