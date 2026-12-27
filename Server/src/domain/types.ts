import type {
  BuilderQuestionType,
  CourseLevel,
  CourseStatus,
  EnrollmentRole,
  InvitationStatus,
  ModuleItemType,
  NotificationType,
  OrganizationMemberRole,
  PresentedQuestion,
  QuestionResult,
  RubricScore,
  SubmissionAnswer,
  SubmissionKind,
  SubmissionStatus,
  UploadedAsset,
  UserRole,
} from '../db/schema'

export type {
  BuilderQuestionType,
  CourseLevel,
  CourseStatus,
  EnrollmentRole,
  InvitationStatus,
  ModuleItemType,
  NotificationType,
  OrganizationMemberRole,
  PresentedQuestion,
  QuestionResult,
  RubricScore,
  SubmissionAnswer,
  SubmissionKind,
  SubmissionStatus,
  UploadedAsset,
  UserRole,
}

// Domain records are plain objects assembled from relational rows. They keep
// the API's historical field names and carry both `id` and `_id` (same UUID
// string) so existing clients that read either keep working unchanged.

export interface UserSummary {
  id: string
  _id: string
  name: string
  username?: string
  email?: string
  photo?: string
  code?: number | null
  lastSeenAt?: Date
}

export interface UserRecord {
  id: string
  _id: string
  username: string
  name: string
  email: string
  photo: string
  passwordHash: string
  passwordChangedAt: Date
  passwordResetToken?: string | null
  passwordResetValidity?: Date | null
  isActive: boolean
  lastSeenAt: Date
  code?: number | null
  mobile: string
  invalidatedTokens: string[]
  role: UserRole
  enrollments: string[]
  organizations: string[]
  isEmailRegistered: boolean
  createdAt: Date
  updatedAt: Date
  toJSON(): Record<string, unknown>
}

export function serializeUser(user: UserRecord): Record<string, unknown> {
  return {
    _id: user._id,
    id: user.id,
    username: user.username,
    name: user.name,
    email: user.email,
    photo: user.photo,
    code: user.code ?? undefined,
    mobile: user.mobile,
    role: user.role,
    enrollments: user.enrollments,
    organizations: user.organizations,
    isActive: user.isActive,
    lastSeenAt: user.lastSeenAt,
    isEmailRegistered: user.isEmailRegistered,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  }
}

export interface SessionRecord {
  id: string
  _id: string
  user: string
  tokenHash: string
  expiresAt: Date
  lastSeenAt: Date
  userAgent?: string | null
  ipHash?: string | null
  createdAt: Date
  updatedAt: Date
}

export interface OrganizationMemberRecord {
  id: string
  _id: string
  user: string
  role: OrganizationMemberRole
  joinedAt: Date
}

export interface OrganizationRecord {
  id: string
  _id: string
  name: string
  slug: string
  createdBy: string | null
  members: OrganizationMemberRecord[]
  createdAt: Date
  updatedAt: Date
}

export interface InvitationRecord {
  id: string
  _id: string
  organization: string
  email: string
  role: OrganizationMemberRole
  token: string
  status: InvitationStatus
  invitedBy: string | null
  expiresAt: Date
  createdAt: Date
}

export interface ModuleItemRecord {
  id: string
  _id: string
  title: string
  type: ModuleItemType
  order: number
  description?: string | null
  url?: string | null
  content?: string | null
  durationMinutes?: number | null
  isPreview: boolean
  asset?: UploadedAsset | null
}

export interface CourseModuleRecord {
  id: string
  _id: string
  title: string
  description?: string | null
  order: number
  moduleItems: ModuleItemRecord[]
}

export interface BuilderQuestionRecord {
  id: string
  _id: string
  prompt: string
  type: BuilderQuestionType
  options: string[]
  correctAnswers: string[]
  explanation?: string | null
  points: number
  pool?: string | null
}

export interface RubricCriterionRecord {
  id: string
  _id: string
  title: string
  description?: string | null
  points: number
}

export interface CourseAssessmentRecord {
  id: string
  _id: string
  kind: SubmissionKind
  title: string
  instructions?: string | null
  order: number
  visibility: 'draft' | 'published'
  questions: BuilderQuestionRecord[]
  randomizeQuestions: boolean
  randomizeAnswers: boolean
  passingScore: number
  timeLimitMinutes?: number | null
  questionPoolSize?: number | null
  dueDate?: Date | null
  attachments: UploadedAsset[]
  rubric: RubricCriterionRecord[]
  submissionLimit: number
}

export interface EnrollmentRecord {
  id: string
  _id: string
  user: string | UserSummary | null
  enrolledAs: EnrollmentRole
  completedItems: string[]
  lastAccessedItemId?: string | null
  lastAccessedAt?: Date | null
  createdAt: Date
}

export interface CourseRecord {
  id: string
  _id: string
  name: string
  subtitle?: string | null
  description?: string | null
  createdBy: string | UserSummary | null
  lastEditedBy?: string | null
  files: string[]
  image?: string | null
  thumbnail?: UploadedAsset | null
  banner?: UploadedAsset | null
  backgroundColor: string
  category?: string | null
  tags: string[]
  language: string
  level: CourseLevel
  durationMinutes?: number | null
  prerequisites: string[]
  pricing: { model: 'free' | 'paid'; amount: number; currency: string }
  seo: { title?: string | null; description?: string | null; slug?: string | null }
  modules: CourseModuleRecord[]
  assessments: CourseAssessmentRecord[]
  status: CourseStatus
  reviewNotes?: string | null
  reviewSubmittedAt?: Date | null
  publishedAt?: Date | null
  draftVersion: number
  enrollments: EnrollmentRecord[]
  createdAt: Date
  updatedAt: Date
}

export interface CourseProgress {
  completedCount: number
  totalCount: number
  percent: number
  completedItems: string[]
  lastAccessedItemId?: string | null
  lastAccessedAt?: Date | null
}

export interface AssessmentSubmissionRecord {
  id: string
  _id: string
  course: string | null
  courseAssessmentId: string
  kind: SubmissionKind
  student: string | UserSummary | null
  status: SubmissionStatus
  attemptNumber: number
  presentedQuestions: PresentedQuestion[]
  answers: SubmissionAnswer[]
  timeLimitExpiresAt?: Date | null
  text?: string | null
  attachments: UploadedAsset[]
  rubricScores: RubricScore[]
  score?: number | null
  maxScore?: number | null
  passed?: boolean | null
  feedback?: string | null
  gradedBy?: string | null
  gradedAt?: Date | null
  questionResults: QuestionResult[]
  startedAt: Date
  submittedAt?: Date | null
  assessmentTitleSnapshot: string
  createdAt: Date
  updatedAt: Date
}

export interface AchievementRecord {
  id: string
  _id: string
  user: string | UserSummary | null
  course: string | { id: string; _id: string; name: string } | null
  score: string
  gradeLetter: string
  finishedAt: Date
  certificate?: string | null
  createdAt: Date
  updatedAt: Date
}

export interface AuditLogRecord {
  id: string
  _id: string
  actor: string | UserSummary | null
  action: string
  targetType: string
  targetId: string
  metadata?: Record<string, unknown> | null
  organization?: string | null
  createdAt: Date
}

export interface NotificationRecord {
  id: string
  _id: string
  user: string
  type: NotificationType
  title: string
  body: string
  link?: string | null
  read: boolean
  createdAt: Date
}

export interface LectureCommentRecord {
  id: string
  _id: string
  user: string | UserSummary | null
  comment: string
  createdAt: Date
  updatedAt: Date
}

export interface LectureCommentsThread {
  courseId: string
  moduleItemId: string
  comments: LectureCommentRecord[]
}

export function idOf(value: string | { _id: string } | null | undefined): string | null {
  if (value == null) return null
  return typeof value === 'string' ? value : value._id
}
