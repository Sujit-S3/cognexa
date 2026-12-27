import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { getDb, isUuid, type Executor } from '../db/client'
import {
  invitations,
  organizationMembers,
  organizations,
  type InvitationStatus,
  type OrganizationMemberRole,
} from '../db/schema'
import type { InvitationRecord, OrganizationRecord } from '../domain/types'

type OrganizationRow = typeof organizations.$inferSelect
type MemberRow = typeof organizationMembers.$inferSelect
type InvitationRow = typeof invitations.$inferSelect

function assemble(rows: OrganizationRow[], memberRows: MemberRow[]): OrganizationRecord[] {
  return rows.map((row) => ({
    id: row.id,
    _id: row.id,
    name: row.name,
    slug: row.slug,
    createdBy: row.createdBy,
    members: memberRows
      .filter((member) => member.organizationId === row.id)
      .map((member) => ({
        id: member.id,
        _id: member.id,
        user: member.userId,
        role: member.role,
        joinedAt: member.joinedAt,
      })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }))
}

async function loadMembers(executor: Executor, orgIds: string[]): Promise<MemberRow[]> {
  if (!orgIds.length) return []
  return executor
    .select()
    .from(organizationMembers)
    .where(inArray(organizationMembers.organizationId, orgIds))
    .orderBy(asc(organizationMembers.joinedAt), asc(organizationMembers.id))
}

export async function getOrganizationById(
  id: string,
  executor: Executor = getDb()
): Promise<OrganizationRecord | null> {
  if (!isUuid(id)) return null
  const [row] = await executor.select().from(organizations).where(eq(organizations.id, id)).limit(1)
  if (!row) return null
  const [record] = assemble([row], await loadMembers(executor, [row.id]))
  return record!
}

export async function slugExists(slug: string, executor: Executor = getDb()): Promise<boolean> {
  const [row] = await executor
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.slug, slug))
    .limit(1)
  return Boolean(row)
}

export async function createOrganization(
  input: { name: string; slug: string; createdBy: string },
  executor: Executor = getDb()
): Promise<OrganizationRecord> {
  const db = executor as ReturnType<typeof getDb>
  const orgId = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(organizations)
      .values({ name: input.name.trim(), slug: input.slug.toLowerCase(), createdBy: input.createdBy })
      .returning({ id: organizations.id })
    await tx.insert(organizationMembers).values({
      organizationId: row!.id,
      userId: input.createdBy,
      role: 'owner',
    })
    return row!.id
  })
  const created = await getOrganizationById(orgId, executor)
  return created!
}

export async function listOrganizationsForUser(
  userId: string,
  executor: Executor = getDb()
): Promise<OrganizationRecord[]> {
  if (!isUuid(userId)) return []
  const memberOrgIds = executor
    .select({ organizationId: organizationMembers.organizationId })
    .from(organizationMembers)
    .where(eq(organizationMembers.userId, userId))
  const rows = await executor
    .select()
    .from(organizations)
    .where(inArray(organizations.id, memberOrgIds))
    .orderBy(desc(organizations.createdAt), desc(organizations.id))
  return assemble(
    rows,
    await loadMembers(
      executor,
      rows.map((row) => row.id)
    )
  )
}

export async function addOrganizationMember(
  organizationId: string,
  userId: string,
  role: OrganizationMemberRole,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(organizationId) || !isUuid(userId)) return false
  const inserted = await executor
    .insert(organizationMembers)
    .values({ organizationId, userId, role })
    .onConflictDoNothing({
      target: [organizationMembers.organizationId, organizationMembers.userId],
    })
    .returning({ id: organizationMembers.id })
  return inserted.length > 0
}

export async function updateOrganizationMemberRole(
  organizationId: string,
  userId: string,
  role: OrganizationMemberRole,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(organizationId) || !isUuid(userId)) return false
  const updated = await executor
    .update(organizationMembers)
    .set({ role })
    .where(
      and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId))
    )
    .returning({ id: organizationMembers.id })
  return updated.length > 0
}

export async function removeOrganizationMember(
  organizationId: string,
  userId: string,
  executor: Executor = getDb()
): Promise<boolean> {
  if (!isUuid(organizationId) || !isUuid(userId)) return false
  const deleted = await executor
    .delete(organizationMembers)
    .where(
      and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId))
    )
    .returning({ id: organizationMembers.id })
  return deleted.length > 0
}

function toInvitation(row: InvitationRow): InvitationRecord {
  return {
    id: row.id,
    _id: row.id,
    organization: row.organizationId,
    email: row.email,
    role: row.role,
    token: row.token,
    status: row.status,
    invitedBy: row.invitedBy,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  }
}

export async function createInvitation(
  input: {
    organization: string
    email: string
    role: OrganizationMemberRole
    token: string
    invitedBy: string
    expiresAt: Date
  },
  executor: Executor = getDb()
): Promise<InvitationRecord> {
  const [row] = await executor
    .insert(invitations)
    .values({
      organizationId: input.organization,
      email: input.email.trim().toLowerCase(),
      role: input.role,
      token: input.token,
      status: 'pending',
      invitedBy: input.invitedBy,
      expiresAt: input.expiresAt,
    })
    .returning()
  return toInvitation(row!)
}

export async function listInvitations(
  organizationId: string,
  executor: Executor = getDb()
): Promise<InvitationRecord[]> {
  if (!isUuid(organizationId)) return []
  const rows = await executor
    .select()
    .from(invitations)
    .where(eq(invitations.organizationId, organizationId))
    .orderBy(desc(invitations.createdAt), desc(invitations.id))
  return rows.map(toInvitation)
}

export async function getInvitation(
  organizationId: string,
  invitationId: string,
  executor: Executor = getDb()
): Promise<InvitationRecord | null> {
  if (!isUuid(organizationId) || !isUuid(invitationId)) return null
  const [row] = await executor
    .select()
    .from(invitations)
    .where(and(eq(invitations.id, invitationId), eq(invitations.organizationId, organizationId)))
    .limit(1)
  return row ? toInvitation(row) : null
}

export async function getInvitationByTokenHash(
  tokenHash: string,
  executor: Executor = getDb()
): Promise<InvitationRecord | null> {
  const [row] = await executor.select().from(invitations).where(eq(invitations.token, tokenHash)).limit(1)
  return row ? toInvitation(row) : null
}

export async function updateInvitationStatus(
  invitationId: string,
  status: InvitationStatus,
  executor: Executor = getDb()
): Promise<InvitationRecord | null> {
  if (!isUuid(invitationId)) return null
  const [row] = await executor
    .update(invitations)
    .set({ status })
    .where(eq(invitations.id, invitationId))
    .returning()
  return row ? toInvitation(row) : null
}
