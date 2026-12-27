import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
// The service imports the repositories (and config/env.ts transitively) — env vars must
// exist before that first import, so set them and defer the imports under test (Pattern B).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

let listNotifications: typeof import('../repositories/misc').listNotifications
let makeUser: typeof import('./fixtures').makeUser
let createNotification: typeof import('../services/notification.service').createNotification
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ listNotifications } = await import('../repositories/misc'))
  ;({ makeUser } = await import('./fixtures'))
  ;({ createNotification } = await import('../services/notification.service'))
  ;({ connectTestDb, disconnectTestDb, clearTestDb } = await import('./testDb'))
  await connectTestDb()
})

afterEach(async () => {
  await clearTestDb()
})

afterAll(async () => {
  await disconnectTestDb()
})

describe('notification service', () => {
  it('persists a notification for the target user', async () => {
    // notifications.user_id is a real foreign key now, so the target must be a stored user.
    const user = await makeUser()
    const created = await createNotification({
      user: user.id,
      type: 'certificate_issued',
      title: 'Certificate ready',
      body: 'Your certificate for Systems Thinking is ready to download.',
      link: '/certificates/verify/CGX-ABC123',
    })

    expect(created.read).toBe(false)
    expect(created.user.toString()).toBe(user.id.toString())

    // No get-by-id repository helper exists; read it back through the owner's list.
    const stored = (await listNotifications(user.id)).find((n) => n.id === created.id)
    expect(stored!.title).toBe('Certificate ready')
  })

  it('rejects an unsupported notification type', async () => {
    const user = await makeUser()
    await expect(
      createNotification({
        user: user.id,
        // @ts-expect-error deliberately invalid for this test
        type: 'course_announcement',
        title: 'x',
        body: 'x',
      })
    ).rejects.toThrow()
  })
})
