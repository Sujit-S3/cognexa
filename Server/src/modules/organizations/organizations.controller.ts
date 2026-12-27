import crypto from 'crypto'
import { Request, Response } from 'express'
import { computeCourseProgress, resolveEnrollmentPrivilege } from '../../domain/courseLogic'
import type { InvitationRecord, OrganizationRecord, UserRecord } from '../../domain/types'
import {
  addOrganizationMember,
  createInvitation,
  createOrganization as createOrganizationRecord,
  getInvitation,
  getInvitationByTokenHash,
  getOrganizationById,
  listInvitations as listInvitationRecords,
  listOrganizationsForUser,
  removeOrganizationMember,
  slugExists,
  updateInvitationStatus,
  updateOrganizationMemberRole,
} from '../../repositories/organizations'
import { enrollAtomic, getCourseById, listCoursesEnrolledBy } from '../../repositories/courses'
import { countAchievementsByUser, listOrganizationAuditLogs } from '../../repositories/misc'
import { findUserByEmail, findUserById, findUsersByIds } from '../../repositories/users'
import { asyncHandler } from '../../middleware/asyncHandler'
import { AppError } from '../../utils/AppError'
import { assertOrgRole, assertOrgRoleHierarchy, getMembership } from '../../utils/organizationAccess'
import { getEnrollment } from '../../utils/courseAccess'
import { recordAuditEvent } from '../../services/auditLog.service'
import { escapeEmailHtml, sendEmail } from '../../services/email.service'
import { env } from '../../config/env'

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex')

function slugify(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 80) || 'org'
  )
}

async function generateUniqueSlug(name: string): Promise<string> {
  const base = slugify(name)
  let slug = base
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (!(await slugExists(slug))) return slug
    slug = `${base}-${crypto.randomBytes(3).toString('hex')}`
  }
  return `${base}-${crypto.randomBytes(4).toString('hex')}`
}

function toMemberUserView(user: UserRecord) {
  return { id: user.id, name: user.name, email: user.email, photo: user.photo }
}

async function serializeOrganization(org: OrganizationRecord) {
  const memberIds = org.members.map((member) => member.user)
  const users = await findUsersByIds(memberIds)
  const usersById = new Map(users.map((user) => [user.id, user]))

  return {
    ...org,
    members: org.members.map((member) => {
      const user = usersById.get(member.user)
      return {
        id: member.id,
        role: member.role,
        joinedAt: member.joinedAt,
        user: user ? toMemberUserView(user) : null,
      }
    }),
  }
}

// A lapsed invitation stays stored as 'pending' until something touches it (accept/revoke) —
// compute the effective status at read time instead of a TTL/cron sweep, per invitation.model.ts.
function effectiveInvitationStatus(invitation: Pick<InvitationRecord, 'status' | 'expiresAt'>) {
  if (invitation.status === 'pending' && invitation.expiresAt.getTime() < Date.now())
    return 'expired' as const
  return invitation.status
}

function serializeInvitation(invitation: InvitationRecord) {
  // Strip the stored token hash so it is never round-tripped to a client.
  const { token: _token, ...value } = invitation
  return { ...value, status: effectiveInvitationStatus(invitation) }
}

async function requireOrg(orgId: string): Promise<OrganizationRecord> {
  const org = await getOrganizationById(orgId)
  if (!org) throw new AppError(404, 'Organization not found')
  return org
}

export const createOrganization = asyncHandler(async (req: Request, res: Response) => {
  const { name } = req.body as { name: string }
  const slug = await generateUniqueSlug(name)
  const creator = req.user!

  const org = await createOrganizationRecord({ name, slug, createdBy: creator.id })

  await recordAuditEvent({
    actor: creator.id,
    action: 'organization.create',
    targetType: 'Organization',
    targetId: org.id,
    organization: org.id,
  })

  res.status(201).json(await serializeOrganization(org))
})

export const listMyOrganizations = asyncHandler(async (req: Request, res: Response) => {
  const orgs = await listOrganizationsForUser(req.user!.id)
  res.json(await Promise.all(orgs.map(serializeOrganization)))
})

export const getOrganization = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin', 'member'])
  res.json(await serializeOrganization(org))
})

export const inviteMember = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const { email, role } = req.body as { email: string; role: 'owner' | 'admin' | 'member' }
  // Without this, an 'admin' member (allowed to invite at all) could invite a brand-new user
  // directly as 'owner', a de facto self-serve path to organization takeover.
  assertOrgRoleHierarchy(org, req.user!.id, req.user!.role, { grantedRole: role })

  const existingUser = await findUserByEmail(email)
  if (existingUser && getMembership(org, existingUser.id)) {
    throw new AppError(409, 'This person is already a member of the organization')
  }

  const plainToken = crypto.randomBytes(32).toString('hex')
  const invitation = await createInvitation({
    organization: org.id,
    email,
    role,
    token: hashToken(plainToken),
    invitedBy: req.user!.id,
    expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
  })

  const inviteUrl = `${env.CLIENT_URL.replace(/\/$/, '')}/invitations/${encodeURIComponent(plainToken)}`
  // org.name is a free-form, user-supplied string (createOrganizationSchema places no character
  // restrictions on it) — escape it before embedding in HTML, same as sendWelcomeEmail already
  // does for a user's display name, so an org name can't inject markup/links into the invite email.
  sendEmail({
    to: email,
    subject: `You're invited to join ${org.name} on Cognexa`,
    html: `<p>You've been invited to join <strong>${escapeEmailHtml(org.name)}</strong> on Cognexa.</p><p><a href="${inviteUrl}">${inviteUrl}</a></p>`,
  }).catch(() => undefined)

  await recordAuditEvent({
    actor: req.user!.id,
    action: 'organization.invite',
    targetType: 'Invitation',
    targetId: invitation.id,
    organization: org.id,
    metadata: { email, role },
  })

  res.status(201).json(serializeInvitation(invitation))
})

export const listInvitations = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const invitations = await listInvitationRecords(org.id)
  res.json(invitations.map(serializeInvitation))
})

export const revokeInvitation = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const invitation = await getInvitation(org.id, req.params.invitationId!)
  if (!invitation) throw new AppError(404, 'Invitation not found')

  if (invitation.status !== 'pending') {
    throw new AppError(409, 'Only a pending invitation can be revoked')
  }
  const revoked = await updateInvitationStatus(invitation.id, 'revoked')

  await recordAuditEvent({
    actor: req.user!.id,
    action: 'organization.invite_revoke',
    targetType: 'Invitation',
    targetId: invitation.id,
    organization: org.id,
  })

  res.json(serializeInvitation(revoked!))
})

export const updateMemberRole = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const { userId } = req.params
  const { role } = req.body as { role: 'owner' | 'admin' | 'member' }
  const membership = getMembership(org, userId!)
  if (!membership) throw new AppError(404, 'This user is not a member of the organization')

  // Without this, an 'admin' member could grant themselves (or anyone) 'owner', or demote a
  // current 'owner' to 'member' — both closing off with assertOrgRole alone since 'owner' and
  // 'admin' are equally privileged for *reaching* this endpoint.
  assertOrgRoleHierarchy(org, req.user!.id, req.user!.role, {
    grantedRole: role,
    targetCurrentRole: membership.role,
  })

  const previousRole = membership.role
  await updateOrganizationMemberRole(org.id, userId!, role)
  const updated = await getOrganizationById(org.id)

  await recordAuditEvent({
    actor: req.user!.id,
    action: 'organization.member_role_change',
    targetType: 'User',
    targetId: membership.user,
    organization: org.id,
    metadata: { from: previousRole, to: role },
  })

  res.json(await serializeOrganization(updated!))
})

export const removeMember = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const { userId } = req.params
  const membership = getMembership(org, userId!)
  if (!membership) throw new AppError(404, 'This user is not a member of the organization')

  // Without this, an 'admin' member could remove the 'owner' outright.
  assertOrgRoleHierarchy(org, req.user!.id, req.user!.role, { targetCurrentRole: membership.role })

  await removeOrganizationMember(org.id, userId!)

  await recordAuditEvent({
    actor: req.user!.id,
    action: 'organization.member_remove',
    targetType: 'User',
    targetId: userId!,
    organization: org.id,
  })

  res.status(204).end()
})

export const assignLearning = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const { userId, courseId } = req.body as { userId: string; courseId: string }
  if (!getMembership(org, userId)) throw new AppError(404, 'This user is not a member of the organization')

  const targetUser = await findUserById(userId)
  if (!targetUser) throw new AppError(404, 'User not found')
  const course = await getCourseById(courseId)
  if (!course) throw new AppError(404, 'Course not found')
  if (course.status !== 'published') throw new AppError(409, 'Only published courses can be assigned')

  // Atomic insert guarded by the enrollment unique constraint — safe against concurrent
  // requests (e.g. a double-clicked "Assign" button).
  const privilege = resolveEnrollmentPrivilege(course, targetUser.id, targetUser.role)
  const enrolled = await enrollAtomic(course.id, targetUser.id, privilege)
  if (!enrolled) throw new AppError(409, 'Member is already enrolled in this course')

  await recordAuditEvent({
    actor: req.user!.id,
    action: 'organization.assign_learning',
    targetType: 'Course',
    targetId: course.id,
    organization: org.id,
    metadata: { userId },
  })

  res.status(201).json({ userId, courseId: course.id })
})

export const getMembersProgress = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const memberIds = org.members.map((member) => member.user)
  const [members, courses, achievementCounts] = await Promise.all([
    findUsersByIds(memberIds),
    listCoursesEnrolledBy(memberIds),
    countAchievementsByUser(memberIds),
  ])
  const achievementsByUser = achievementCounts

  const progress = members.map((member) => {
    const memberCourses = courses.filter((course) => getEnrollment(course, member.id))
    return {
      userId: member.id,
      name: member.name,
      email: member.email,
      certificatesEarned: achievementsByUser.get(member.id) ?? 0,
      courses: memberCourses.map((course) => ({
        courseId: course.id,
        courseName: course.name,
        progress: computeCourseProgress(course, member.id),
      })),
    }
  })

  res.json(progress)
})

export const getOrganizationAuditLog = asyncHandler(async (req: Request, res: Response) => {
  const org = await requireOrg(req.params.orgId!)
  assertOrgRole(org, req.user!.id, req.user!.role, ['owner', 'admin'])

  const entries = await listOrganizationAuditLogs(org.id)

  // The actor is null if that account was since self-deleted — render a fallback
  // instead of crashing (see admin.controller.ts#getAuditLog for the same guard).
  res.json(
    entries.map((entry) => ({
      ...entry,
      actor: entry.actor ?? { id: null, name: 'Deleted user', email: '' },
    }))
  )
})

export const getInvitationByToken = asyncHandler(async (req: Request, res: Response) => {
  const invitation = await getInvitationByTokenHash(hashToken(req.params.token!))
  if (!invitation) throw new AppError(404, 'Invitation not found')
  const org = await getOrganizationById(invitation.organization)
  if (!org) throw new AppError(404, 'Organization not found')

  res.json({
    id: invitation.id,
    organization: { id: org.id, name: org.name },
    email: invitation.email,
    role: invitation.role,
    status: effectiveInvitationStatus(invitation),
  })
})

export const acceptInvitation = asyncHandler(async (req: Request, res: Response) => {
  const invitation = await getInvitationByTokenHash(hashToken(req.params.token!))
  if (!invitation) throw new AppError(404, 'Invitation not found')

  if (invitation.email !== req.user!.email) {
    throw new AppError(403, 'This invitation was sent to a different email address')
  }
  if (effectiveInvitationStatus(invitation) !== 'pending') {
    throw new AppError(409, 'This invitation is no longer valid')
  }

  let org = await getOrganizationById(invitation.organization)
  if (!org) throw new AppError(404, 'Organization not found')

  if (!getMembership(org, req.user!.id)) {
    await addOrganizationMember(org.id, req.user!.id, invitation.role)
    org = (await getOrganizationById(org.id)) ?? org
  }

  await updateInvitationStatus(invitation.id, 'accepted')

  await recordAuditEvent({
    actor: req.user!.id,
    action: 'organization.invite_accept',
    targetType: 'Organization',
    targetId: org.id,
    organization: org.id,
  })

  res.json(await serializeOrganization(org))
})
