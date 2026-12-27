import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
// The controller imports the repositories (and config/env.ts transitively) — env vars must
// exist before that first import, so set them and defer the imports under test (Pattern B).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let createNotificationRecord: typeof import('../repositories/misc').createNotificationRecord
let countUnreadNotifications: typeof import('../repositories/misc').countUnreadNotifications
let markNotificationRead: typeof import('../repositories/misc').markNotificationRead
let makeUser: typeof import('./fixtures').makeUser
let notifications: typeof import('../modules/notifications/notifications.controller')
let invokeMiddleware: typeof import('./testHttp').invokeMiddleware
let mockReq: typeof import('./testHttp').mockReq
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ createNotificationRecord, countUnreadNotifications, markNotificationRead } =
    await import('../repositories/misc'))
  ;({ makeUser } = await import('./fixtures'))
  notifications = await import('../modules/notifications/notifications.controller')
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

// notifications.user_id is a real foreign key now, so the caller must be a stored user
// rather than a made-up id.
async function createUser() {
  const user = await makeUser({ role: 'student' })
  return { _id: user._id, role: user.role }
}

// createNotificationRecord always inserts unread (the column defaults false and the
// repository takes no read flag), so a pre-read row is seeded by marking it read after.
async function createNotification(input: {
  user: string
  type: 'certificate_issued' | 'quiz_graded'
  title: string
  body: string
  read: boolean
}) {
  const created = await createNotificationRecord({
    user: input.user,
    type: input.type,
    title: input.title,
    body: input.body,
  })
  if (input.read) await markNotificationRead(created.id, input.user)
  return created
}

describe('GET /notifications', () => {
  it("lists only the caller's own notifications, most recent first", async () => {
    const user = await createUser()
    const stranger = await createUser()
    await createNotification({
      user: user._id,
      type: 'certificate_issued',
      title: 'First',
      body: 'x',
      read: false,
    })
    await createNotification({ user: user._id, type: 'quiz_graded', title: 'Second', body: 'x', read: false })
    await createNotification({
      user: stranger._id,
      type: 'quiz_graded',
      title: 'Not mine',
      body: 'x',
      read: false,
    })

    const { body } = await invokeMiddleware<Array<{ title: string }>>(
      notifications.getNotifications,
      mockReq({ user })
    )

    expect(body.map((n) => n.title)).toEqual(['Second', 'First'])
  })
})

describe('GET /notifications/unread-count', () => {
  it('counts only unread notifications for the caller', async () => {
    const user = await createUser()
    await createNotification({
      user: user._id,
      type: 'certificate_issued',
      title: 'a',
      body: 'x',
      read: false,
    })
    await createNotification({ user: user._id, type: 'quiz_graded', title: 'b', body: 'x', read: true })

    const { body } = await invokeMiddleware<{ count: number }>(
      notifications.getUnreadCount,
      mockReq({ user })
    )
    expect(body.count).toBe(1)
  })
})

describe('POST /notifications/:notificationId/read', () => {
  it('marks a notification read', async () => {
    const user = await createUser()
    const created = await createNotification({
      user: user._id,
      type: 'certificate_issued',
      title: 'a',
      body: 'x',
      read: false,
    })

    const { body } = await invokeMiddleware<{ read: boolean }>(
      notifications.markAsRead,
      mockReq({ params: { notificationId: created._id.toString() }, user })
    )
    expect(body.read).toBe(true)
  })

  it("cannot mark another user's notification as read", async () => {
    const owner = await createUser()
    const intruder = await createUser()
    const created = await createNotification({
      user: owner._id,
      type: 'certificate_issued',
      title: 'a',
      body: 'x',
      read: false,
    })

    const { next } = await invokeMiddleware(
      notifications.markAsRead,
      mockReq({ params: { notificationId: created._id.toString() }, user: intruder })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 404 })
  })
})

describe('POST /notifications/read-all', () => {
  it('marks every unread notification for the caller as read, leaving others untouched', async () => {
    const user = await createUser()
    const stranger = await createUser()
    await createNotification({
      user: user._id,
      type: 'certificate_issued',
      title: 'a',
      body: 'x',
      read: false,
    })
    await createNotification({ user: user._id, type: 'quiz_graded', title: 'b', body: 'x', read: false })
    await createNotification({ user: stranger._id, type: 'quiz_graded', title: 'c', body: 'x', read: false })

    await invokeMiddleware(notifications.markAllAsRead, mockReq({ user }))

    expect(await countUnreadNotifications(user._id)).toBe(0)
    expect(await countUnreadNotifications(stranger._id)).toBe(1)
  })
})
