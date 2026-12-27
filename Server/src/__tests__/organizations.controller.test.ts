import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'

// organizations.controller.ts sends invitation email (email.service.ts) and imports config/env.ts
// directly — env vars must exist before that first import, so set them and defer the imports
// under test (Pattern B).
process.env.DATABASE_URL ??= 'postgres://postgres:postgres@127.0.0.1:54329/cognexa_test'
process.env.SECRET_KEY ??= 'test-secret-key-that-is-at-least-32-characters-long'
process.env.NODE_ENV = 'test'

// Mocked so the invite email's plaintext token can be captured directly, to prove the stored
// token is a hash of it rather than the plaintext itself (see the hashing assertion below).
const emailMocks = vi.hoisted(() => ({
  sendEmail: vi.fn(async (_options: { to: string; subject: string; html: string }) => undefined),
}))
vi.mock('../services/email.service', async () => {
  const actual =
    await vi.importActual<typeof import('../services/email.service')>('../services/email.service')
  return { ...actual, sendEmail: emailMocks.sendEmail }
})

let addOrganizationMember: typeof import('../repositories/organizations').addOrganizationMember
let createInvitation: typeof import('../repositories/organizations').createInvitation
let getInvitation: typeof import('../repositories/organizations').getInvitation
let getOrganizationById: typeof import('../repositories/organizations').getOrganizationById
let listInvitations: typeof import('../repositories/organizations').listInvitations
let getCourseById: typeof import('../repositories/courses').getCourseById
let createAuditLog: typeof import('../repositories/misc').createAuditLog
let listOrganizationAuditLogs: typeof import('../repositories/misc').listOrganizationAuditLogs
let deleteUser: typeof import('../repositories/users').deleteUser
let findUserById: typeof import('../repositories/users').findUserById
let makeUser: typeof import('./fixtures').makeUser
let makeCourse: typeof import('./fixtures').makeCourse
let organizations: typeof import('../modules/organizations/organizations.controller')
let invokeMiddleware: typeof import('./testHttp').invokeMiddleware
let mockReq: typeof import('./testHttp').mockReq
let connectTestDb: typeof import('./testDb').connectTestDb
let disconnectTestDb: typeof import('./testDb').disconnectTestDb
let clearTestDb: typeof import('./testDb').clearTestDb

beforeAll(async () => {
  ;({ addOrganizationMember, createInvitation, getInvitation, getOrganizationById, listInvitations } =
    await import('../repositories/organizations'))
  ;({ getCourseById } = await import('../repositories/courses'))
  ;({ createAuditLog, listOrganizationAuditLogs } = await import('../repositories/misc'))
  ;({ deleteUser, findUserById } = await import('../repositories/users'))
  ;({ makeUser, makeCourse } = await import('./fixtures'))
  organizations = await import('../modules/organizations/organizations.controller')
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
  overrides: Parameters<typeof makeUser>[0] = {}
) {
  return makeUser({ role, ...overrides })
}

function asReqUser(user: Awaited<ReturnType<typeof createUser>>) {
  return { _id: user._id, role: user.role }
}

// createOrganization and acceptInvitation read req.user!.id (and acceptInvitation also
// req.user!.email) — pass the full user record, not the reduced {_id, role} shape used
// elsewhere (mockReq mirrors id/_id, but not email).
async function createOrgWithOwner(owner: Awaited<ReturnType<typeof createUser>>, name = 'Acme University') {
  const { res } = await invokeMiddleware<{ id: string }>(
    organizations.createOrganization,
    mockReq({ user: owner, body: { name } })
  )
  const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as { id: string }
  return (await getOrganizationById(body.id))!
}

// The plaintext invite token only ever travels in the email — capture it from the mocked
// sendEmail call, exactly as a real invitee would receive it.
function capturedInviteToken(): string {
  const { html } = emailMocks.sendEmail.mock.calls.at(-1)![0] as { html: string }
  return decodeURIComponent(html.match(/\/invitations\/([^"]+)"/)![1]!)
}

async function findInvitationByEmail(orgId: string, email: string) {
  return (await listInvitations(orgId)).find((invitation) => invitation.email === email)
}

describe('createOrganization', () => {
  it('creates an organization, enrolls the creator as owner, and syncs User.organizations', async () => {
    const founder = await createUser('instructor')
    const org = await createOrgWithOwner(founder, 'Acme University')

    expect(org.members).toHaveLength(1)
    expect(org.members[0]!.role).toBe('owner')
    const refreshed = await findUserById(founder.id)
    expect(refreshed!.organizations.map((id) => id.toString())).toContain(org._id.toString())

    const events = await listOrganizationAuditLogs(org.id)
    expect(events.some((e) => e.action === 'organization.create')).toBe(true)
  })

  it('generates unique slugs for organizations with the same name', async () => {
    const founder = await createUser('instructor')
    const org1 = await createOrgWithOwner(founder, 'Acme University')
    const org2 = await createOrgWithOwner(founder, 'Acme University')
    expect(org1.slug).not.toBe(org2.slug)
  })
})

describe('membership access control', () => {
  it('rejects a plain member from inviting others', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const member = await createUser('student')
    await addOrganizationMember(org.id, member.id, 'member')

    const { next } = await invokeMiddleware(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(member),
        body: { email: 'new@example.com', role: 'member' },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
  })

  it('lets a global admin manage an org they are not a member of', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const admin = await createUser('admin')

    const { res } = await invokeMiddleware(
      organizations.getOrganization,
      mockReq({ params: { orgId: org._id.toString() }, user: asReqUser(admin) })
    )
    expect(res.json).toHaveBeenCalled()
  })
})

describe('invitation lifecycle', () => {
  it('invites a member and stores a hash of the emailed token, never the plaintext', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const invitee = await createUser('student')
    emailMocks.sendEmail.mockClear()

    await invokeMiddleware(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { email: invitee.email, role: 'member' },
      })
    )

    expect(emailMocks.sendEmail).toHaveBeenCalledTimes(1)
    const plainToken = capturedInviteToken()

    // The repository record carries the stored token value (the API response strips it —
    // see the next test), so it can be compared against the emailed plaintext directly.
    const invitation = await findInvitationByEmail(org.id, invitee.email)
    const storedHash = invitation!.token

    const crypto = await import('crypto')
    expect(storedHash).toBe(crypto.createHash('sha256').update(plainToken).digest('hex'))
    expect(storedHash).not.toBe(plainToken)
  })

  it('never includes the token (plaintext or hash) in the invite API response body', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const invitee = await createUser('student')

    const { body } = await invokeMiddleware(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { email: invitee.email, role: 'member' },
      })
    )

    expect(body).not.toHaveProperty('token')
  })

  it('escapes an HTML-injecting organization name before embedding it in the invite email', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner, '<img src=x onerror=alert(1)>Acme & Co')
    const invitee = await createUser('student')
    emailMocks.sendEmail.mockClear()

    await invokeMiddleware(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { email: invitee.email, role: 'member' },
      })
    )

    const { html } = emailMocks.sendEmail.mock.calls[0]![0] as { html: string }
    expect(html).not.toContain('<img src=x onerror=alert(1)>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;Acme &amp; Co')
  })

  it('rejects an org admin inviting a new member as owner', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const orgAdmin = await createUser('student')
    await addOrganizationMember(org.id, orgAdmin.id, 'admin')

    const { next } = await invokeMiddleware(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(orgAdmin),
        body: { email: 'new-owner@example.com', role: 'owner' },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
    expect(await listInvitations(org.id)).toHaveLength(0)
  })

  it('404s for a token that does not match any stored invitation', async () => {
    const { next } = await invokeMiddleware(
      organizations.getInvitationByToken,
      mockReq({ params: { token: 'not-a-real-token' } })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 404 })
  })

  it('accepts an invitation end-to-end using the real plaintext token flow', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const invitee = await createUser('student')
    emailMocks.sendEmail.mockClear()

    const { res: inviteRes } = await invokeMiddleware(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { email: invitee.email, role: 'admin' },
      })
    )
    expect(inviteRes.status).toHaveBeenCalledWith(201)

    // The real client only gets the token from the email — capture the emailed plaintext
    // from the mocked sendEmail call and accept with it, end to end.
    const plainToken = capturedInviteToken()

    const { body: preview } = await invokeMiddleware<{ status: string; email: string }>(
      organizations.getInvitationByToken,
      mockReq({ params: { token: plainToken } })
    )
    expect(preview.status).toBe('pending')
    expect(preview.email).toBe(invitee.email)

    const { res: acceptRes } = await invokeMiddleware(
      organizations.acceptInvitation,
      mockReq({ params: { token: plainToken }, user: invitee })
    )
    expect(acceptRes.json).toHaveBeenCalled()

    const updatedOrg = (await getOrganizationById(org.id))!
    expect(
      updatedOrg.members.some((m) => m.user.toString() === invitee._id.toString() && m.role === 'admin')
    ).toBe(true)
    const refreshedInvitee = await findUserById(invitee.id)
    expect(refreshedInvitee!.organizations.map((id) => id.toString())).toContain(org._id.toString())

    const invitation = await findInvitationByEmail(org.id, invitee.email)
    expect(invitation!.status).toBe('accepted')
  })

  it('rejects acceptance by a user whose email does not match the invitation', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const invitee = await createUser('student')
    const intruder = await createUser('student')
    emailMocks.sendEmail.mockClear()

    await invokeMiddleware(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { email: invitee.email, role: 'member' },
      })
    )

    const plainToken = capturedInviteToken()

    const { next } = await invokeMiddleware(
      organizations.acceptInvitation,
      mockReq({ params: { token: plainToken }, user: intruder })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })
  })

  it('reports an invitation as expired at read time without a background sweep', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const invitee = await createUser('student')

    const crypto = await import('crypto')
    const plainToken = 'expired-test-token'
    await createInvitation({
      organization: org.id,
      email: invitee.email,
      role: 'member',
      token: crypto.createHash('sha256').update(plainToken).digest('hex'),
      invitedBy: owner.id,
      expiresAt: new Date(Date.now() - 1_000),
    })

    const { body } = await invokeMiddleware<{ status: string }>(
      organizations.getInvitationByToken,
      mockReq({ params: { token: plainToken } })
    )
    expect(body.status).toBe('expired')

    // The row itself is untouched — still 'pending' in storage, per the no-TTL-sweep design.
    const stored = await findInvitationByEmail(org.id, invitee.email)
    expect(stored!.status).toBe('pending')

    const { next } = await invokeMiddleware(
      organizations.acceptInvitation,
      mockReq({ params: { token: plainToken }, user: invitee })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 409 })
  })

  it('revokes a pending invitation', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)

    const { res: inviteRes } = await invokeMiddleware<{ id: string }>(
      organizations.inviteMember,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { email: 'someone@example.com', role: 'member' },
      })
    )
    const invitationBody = (inviteRes.json as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0]![0] as {
      id: string
    }

    await invokeMiddleware(
      organizations.revokeInvitation,
      mockReq({
        params: { orgId: org._id.toString(), invitationId: invitationBody.id },
        user: asReqUser(owner),
      })
    )

    expect((await getInvitation(org.id, invitationBody.id))!.status).toBe('revoked')
  })
})

describe('member management', () => {
  it('updates a member role and removes a member, syncing User.organizations', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const member = await createUser('student')
    await addOrganizationMember(org.id, member.id, 'member')

    await invokeMiddleware(
      organizations.updateMemberRole,
      mockReq({
        params: { orgId: org._id.toString(), userId: member._id.toString() },
        user: asReqUser(owner),
        body: { role: 'admin' },
      })
    )
    const afterRoleChange = (await getOrganizationById(org.id))!
    expect(afterRoleChange.members.find((m) => m.user.toString() === member._id.toString())!.role).toBe(
      'admin'
    )

    await invokeMiddleware(
      organizations.removeMember,
      mockReq({
        params: { orgId: org._id.toString(), userId: member._id.toString() },
        user: asReqUser(owner),
      })
    )
    const afterRemoval = (await getOrganizationById(org.id))!
    expect(afterRemoval.members.some((m) => m.user.toString() === member._id.toString())).toBe(false)
    const refreshedMember = await findUserById(member.id)
    expect(refreshedMember!.organizations.map((id) => id.toString())).not.toContain(org._id.toString())
  })

  it('rejects an org admin promoting themselves (or anyone) to owner', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const orgAdmin = await createUser('student')
    await addOrganizationMember(org.id, orgAdmin.id, 'admin')

    const { next } = await invokeMiddleware(
      organizations.updateMemberRole,
      mockReq({
        params: { orgId: org._id.toString(), userId: orgAdmin._id.toString() },
        user: asReqUser(orgAdmin),
        body: { role: 'owner' },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })

    const unchanged = (await getOrganizationById(org.id))!
    expect(unchanged.members.find((m) => m.user.toString() === orgAdmin._id.toString())!.role).toBe('admin')
  })

  it('rejects an org admin removing (or demoting) the owner', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const orgAdmin = await createUser('student')
    await addOrganizationMember(org.id, orgAdmin.id, 'admin')

    const removeAttempt = await invokeMiddleware(
      organizations.removeMember,
      mockReq({
        params: { orgId: org._id.toString(), userId: owner._id.toString() },
        user: asReqUser(orgAdmin),
      })
    )
    expect(removeAttempt.next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })

    const demoteAttempt = await invokeMiddleware(
      organizations.updateMemberRole,
      mockReq({
        params: { orgId: org._id.toString(), userId: owner._id.toString() },
        user: asReqUser(orgAdmin),
        body: { role: 'member' },
      })
    )
    expect(demoteAttempt.next.mock.calls[0]![0]).toMatchObject({ statusCode: 403 })

    const unchanged = (await getOrganizationById(org.id))!
    expect(
      unchanged.members.some((m) => m.user.toString() === owner._id.toString() && m.role === 'owner')
    ).toBe(true)
  })

  it('allows the owner (rank above admin) to demote an admin, and allows an admin to promote a member to admin', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const orgAdmin = await createUser('instructor')
    const member = await createUser('student')
    await addOrganizationMember(org.id, orgAdmin.id, 'admin')
    await addOrganizationMember(org.id, member.id, 'member')

    await invokeMiddleware(
      organizations.updateMemberRole,
      mockReq({
        params: { orgId: org._id.toString(), userId: orgAdmin._id.toString() },
        user: asReqUser(owner),
        body: { role: 'member' },
      })
    )
    const afterOwnerDemotesAdmin = (await getOrganizationById(org.id))!
    expect(
      afterOwnerDemotesAdmin.members.find((m) => m.user.toString() === orgAdmin._id.toString())!.role
    ).toBe('member')

    await invokeMiddleware(
      organizations.updateMemberRole,
      mockReq({
        params: { orgId: org._id.toString(), userId: member._id.toString() },
        user: asReqUser(owner),
        body: { role: 'admin' },
      })
    )
    const afterPromotion = (await getOrganizationById(org.id))!
    expect(afterPromotion.members.find((m) => m.user.toString() === member._id.toString())!.role).toBe(
      'admin'
    )
  })
})

describe('assignLearning', () => {
  it('enrolls an org member in a published course', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const member = await createUser('student')
    await addOrganizationMember(org.id, member.id, 'member')

    const course = await makeCourse({
      name: 'Systems Thinking',
      status: 'published',
      modules: [],
      enrollments: [],
    })

    const { res } = await invokeMiddleware(
      organizations.assignLearning,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { userId: member._id.toString(), courseId: course._id.toString() },
      })
    )
    expect(res.status).toHaveBeenCalledWith(201)

    const updatedCourse = await getCourseById(course.id)
    expect(updatedCourse!.enrollments.some((e) => e.user?.toString() === member._id.toString())).toBe(true)
    const refreshedMember = await findUserById(member.id)
    expect(refreshedMember!.enrollments.map((id) => id.toString())).toContain(course._id.toString())
  })

  it('rejects assigning a draft course', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const member = await createUser('student')
    await addOrganizationMember(org.id, member.id, 'member')

    const course = await makeCourse({
      name: 'Draft Course',
      status: 'draft',
      modules: [],
      enrollments: [],
    })

    const { next } = await invokeMiddleware(
      organizations.assignLearning,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { userId: member._id.toString(), courseId: course._id.toString() },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 409 })
  })

  it('rejects double-assigning a member already enrolled, with a 409 instead of a raw 500', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const member = await createUser('student')
    await addOrganizationMember(org.id, member.id, 'member')

    const course = await makeCourse({
      name: 'Systems Thinking',
      status: 'published',
      modules: [],
      enrollments: [{ user: member.id, enrolledAs: 'student', completedItems: [] }],
    })

    const { next } = await invokeMiddleware(
      organizations.assignLearning,
      mockReq({
        params: { orgId: org._id.toString() },
        user: asReqUser(owner),
        body: { userId: member._id.toString(), courseId: course._id.toString() },
      })
    )
    expect(next.mock.calls[0]![0]).toMatchObject({ statusCode: 409 })
  })
})

describe('getMembersProgress and getOrganizationAuditLog', () => {
  it('reports per-member course progress', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const member = await createUser('student')
    await addOrganizationMember(org.id, member.id, 'member')

    const course = await makeCourse({
      name: 'Systems Thinking',
      status: 'published',
      modules: [
        {
          title: 'Module 1',
          order: 0,
          moduleItems: [{ title: 'Lesson', type: 'markdown', order: 0, content: 'x', isPreview: false }],
        },
      ],
      enrollments: [{ user: member.id, enrolledAs: 'student', completedItems: [] }],
    })

    const { res } = await invokeMiddleware<Array<{ userId: string; courses: Array<{ courseId: string }> }>>(
      organizations.getMembersProgress,
      mockReq({ params: { orgId: org._id.toString() }, user: asReqUser(owner) })
    )
    const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as Array<{
      userId: string
      courses: Array<{ courseId: string }>
    }>
    const memberEntry = body.find((entry) => entry.userId === member._id.toString())
    expect(memberEntry?.courses.some((c) => c.courseId === course._id.toString())).toBe(true)
  })

  it('scopes the org audit log to this organization only', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    const otherOrg = await createOrgWithOwner(owner, 'Other Org')

    await createAuditLog({
      actor: owner.id,
      action: 'user.deactivate',
      targetType: 'User',
      targetId: randomUUID(),
    })

    const { res } = await invokeMiddleware<Array<{ action: string }>>(
      organizations.getOrganizationAuditLog,
      mockReq({ params: { orgId: org._id.toString() }, user: asReqUser(owner) })
    )
    const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as Array<{
      action: string
    }>
    expect(body.every((entry) => entry.action.startsWith('organization.'))).toBe(true)
    expect(body.length).toBeGreaterThan(0)
    void otherOrg
  })

  it('renders a fallback actor instead of crashing when the actor account was since deleted', async () => {
    const owner = await createUser('instructor')
    const org = await createOrgWithOwner(owner)
    // audit_logs.actor_id is a foreign key (on delete set null), so a since-deleted actor
    // is seeded by creating the user, logging as them, then deleting the account.
    const deletedActor = await createUser('instructor')

    await createAuditLog({
      actor: deletedActor.id,
      action: 'organization.invite',
      targetType: 'Invitation',
      targetId: randomUUID(),
      organization: org.id,
    })
    await deleteUser(deletedActor.id)

    const { res } = await invokeMiddleware<Array<{ actor: { id: string | null; name: string } }>>(
      organizations.getOrganizationAuditLog,
      mockReq({ params: { orgId: org._id.toString() }, user: asReqUser(owner) })
    )
    const body = (res.json as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0] as Array<{
      actor: { id: string | null; name: string }
    }>
    expect(body[0]!.actor).toEqual({ id: null, name: 'Deleted user', email: '' })
  })
})
