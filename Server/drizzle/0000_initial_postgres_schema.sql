CREATE TABLE "achievements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"course_id" uuid,
	"score" varchar(32) NOT NULL,
	"grade_letter" varchar(8) NOT NULL,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL,
	"certificate" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assessment_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assessment_id" uuid NOT NULL,
	"prompt" varchar(10000) NOT NULL,
	"type" text NOT NULL,
	"options" text[] DEFAULT '{}' NOT NULL,
	"correct_answers" text[] DEFAULT '{}' NOT NULL,
	"explanation" varchar(10000),
	"points" integer DEFAULT 1 NOT NULL,
	"pool" varchar(120),
	"sort_order" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "assessment_questions_type_check" CHECK ("assessment_questions"."type" in ('mcq', 'multiple_select', 'true_false', 'fill_blank'))
);
--> statement-breakpoint
CREATE TABLE "assessment_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid,
	"course_assessment_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"student_id" uuid,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"attempt_number" integer DEFAULT 1 NOT NULL,
	"presented_questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"time_limit_expires_at" timestamp with time zone,
	"text" varchar(50000),
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rubric_scores" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"score" numeric,
	"max_score" numeric,
	"passed" boolean,
	"feedback" varchar(10000),
	"graded_by" uuid,
	"graded_at" timestamp with time zone,
	"question_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone,
	"assessment_title_snapshot" varchar(160) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assessment_submissions_kind_check" CHECK ("assessment_submissions"."kind" in ('quiz', 'assignment')),
	CONSTRAINT "assessment_submissions_status_check" CHECK ("assessment_submissions"."status" in ('in_progress', 'submitted', 'graded'))
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"action" varchar(120) NOT NULL,
	"target_type" varchar(60) NOT NULL,
	"target_id" uuid NOT NULL,
	"metadata" jsonb,
	"organization_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "course_assessments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" varchar(160) NOT NULL,
	"instructions" varchar(100000),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"visibility" text DEFAULT 'draft' NOT NULL,
	"randomize_questions" boolean DEFAULT false NOT NULL,
	"randomize_answers" boolean DEFAULT false NOT NULL,
	"passing_score" numeric DEFAULT 70 NOT NULL,
	"time_limit_minutes" integer,
	"question_pool_size" integer,
	"due_date" timestamp with time zone,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"submission_limit" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "course_assessments_kind_check" CHECK ("course_assessments"."kind" in ('quiz', 'assignment')),
	CONSTRAINT "course_assessments_visibility_check" CHECK ("course_assessments"."visibility" in ('draft', 'published'))
);
--> statement-breakpoint
CREATE TABLE "course_enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enrolled_as" text NOT NULL,
	"last_accessed_item_id" uuid,
	"last_accessed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_enrollments_enrolled_as_check" CHECK ("course_enrollments"."enrolled_as" in ('student', 'instructor', 'admin'))
);
--> statement-breakpoint
CREATE TABLE "course_modules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"title" varchar(160) NOT NULL,
	"description" varchar(2000),
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "courses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(160) NOT NULL,
	"subtitle" varchar(240),
	"description" varchar(20000),
	"created_by" uuid,
	"last_edited_by" uuid,
	"files" text[] DEFAULT '{}' NOT NULL,
	"image" text,
	"thumbnail" jsonb,
	"banner" jsonb,
	"background_color" varchar(32) DEFAULT '#4F46E5' NOT NULL,
	"category" varchar(120),
	"tags" text[] DEFAULT '{}' NOT NULL,
	"language" varchar(80) DEFAULT 'English' NOT NULL,
	"level" text DEFAULT 'all-levels' NOT NULL,
	"duration_minutes" integer,
	"prerequisites" text[] DEFAULT '{}' NOT NULL,
	"pricing_model" text DEFAULT 'free' NOT NULL,
	"pricing_amount" numeric DEFAULT 0 NOT NULL,
	"pricing_currency" varchar(3) DEFAULT 'USD' NOT NULL,
	"seo_title" varchar(70),
	"seo_description" varchar(170),
	"seo_slug" varchar(120),
	"status" text DEFAULT 'draft' NOT NULL,
	"review_notes" varchar(5000),
	"review_submitted_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"draft_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courses_status_check" CHECK ("courses"."status" in ('draft', 'review', 'published', 'archived')),
	CONSTRAINT "courses_level_check" CHECK ("courses"."level" in ('beginner', 'intermediate', 'advanced', 'all-levels')),
	CONSTRAINT "courses_pricing_model_check" CHECK ("courses"."pricing_model" in ('free', 'paid')),
	CONSTRAINT "courses_draft_version_check" CHECK ("courses"."draft_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "enrollment_completed_items" (
	"enrollment_id" uuid NOT NULL,
	"module_item_id" uuid NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "enrollment_completed_items_enrollment_id_module_item_id_pk" PRIMARY KEY("enrollment_id","module_item_id")
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"email" varchar(320) NOT NULL,
	"role" text NOT NULL,
	"token" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"invited_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitations_role_check" CHECK ("invitations"."role" in ('owner', 'admin', 'member')),
	CONSTRAINT "invitations_status_check" CHECK ("invitations"."status" in ('pending', 'accepted', 'expired', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "module_item_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"module_item_id" uuid NOT NULL,
	"user_id" uuid,
	"comment" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "module_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"module_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"title" varchar(160) NOT NULL,
	"type" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"description" varchar(2000),
	"url" varchar(2048),
	"content" varchar(100000),
	"duration_minutes" integer,
	"is_preview" boolean DEFAULT false NOT NULL,
	"asset" jsonb,
	CONSTRAINT "module_items_type_check" CHECK ("module_items"."type" in ('video', 'pdf', 'markdown', 'rich_text', 'external_url', 'youtube', 'live_session', 'file'))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"title" varchar(200) NOT NULL,
	"body" varchar(2000) NOT NULL,
	"link" varchar(2048),
	"read" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" in ('quiz_graded', 'assignment_graded', 'certificate_issued'))
);
--> statement-breakpoint
CREATE TABLE "organization_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_members_role_check" CHECK ("organization_members"."role" in ('owner', 'admin', 'member'))
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(160) NOT NULL,
	"slug" varchar(200) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rubric_criteria" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assessment_id" uuid NOT NULL,
	"title" varchar(160) NOT NULL,
	"description" varchar(2000),
	"points" numeric NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_agent" varchar(512),
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" varchar(120) NOT NULL,
	"name" varchar(200) NOT NULL,
	"email" varchar(320) NOT NULL,
	"photo" text DEFAULT 'https://www.w3schools.com/howto/img_avatar.png' NOT NULL,
	"password_hash" text NOT NULL,
	"password_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"password_reset_token" text,
	"password_reset_validity" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT 'epoch'::timestamptz NOT NULL,
	"code" bigint,
	"mobile" varchar(32) NOT NULL,
	"invalidated_tokens" text[] DEFAULT '{}' NOT NULL,
	"role" text DEFAULT 'student' NOT NULL,
	"is_email_registered" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_role_check" CHECK ("users"."role" in ('admin', 'student', 'instructor'))
);
--> statement-breakpoint
ALTER TABLE "achievements" ADD CONSTRAINT "achievements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "achievements" ADD CONSTRAINT "achievements_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_questions" ADD CONSTRAINT "assessment_questions_assessment_id_course_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "course_assessments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_submissions" ADD CONSTRAINT "assessment_submissions_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_submissions" ADD CONSTRAINT "assessment_submissions_student_id_users_id_fk" FOREIGN KEY ("student_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assessment_submissions" ADD CONSTRAINT "assessment_submissions_graded_by_users_id_fk" FOREIGN KEY ("graded_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_assessments" ADD CONSTRAINT "course_assessments_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD CONSTRAINT "course_enrollments_last_accessed_item_id_module_items_id_fk" FOREIGN KEY ("last_accessed_item_id") REFERENCES "module_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_modules" ADD CONSTRAINT "course_modules_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_last_edited_by_users_id_fk" FOREIGN KEY ("last_edited_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment_completed_items" ADD CONSTRAINT "enrollment_completed_items_enrollment_id_course_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "course_enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "enrollment_completed_items" ADD CONSTRAINT "enrollment_completed_items_module_item_id_module_items_id_fk" FOREIGN KEY ("module_item_id") REFERENCES "module_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_item_comments" ADD CONSTRAINT "module_item_comments_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_item_comments" ADD CONSTRAINT "module_item_comments_module_item_id_module_items_id_fk" FOREIGN KEY ("module_item_id") REFERENCES "module_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_item_comments" ADD CONSTRAINT "module_item_comments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_items" ADD CONSTRAINT "module_items_module_id_course_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "course_modules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_items" ADD CONSTRAINT "module_items_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rubric_criteria" ADD CONSTRAINT "rubric_criteria_assessment_id_course_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "course_assessments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "achievements_course_user_idx" ON "achievements" USING btree ("course_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "achievements_certificate_unique" ON "achievements" USING btree ("certificate") WHERE "achievements"."certificate" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "achievements_course_user_unique" ON "achievements" USING btree ("course_id","user_id") WHERE "achievements"."course_id" is not null and "achievements"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "assessment_questions_assessment_order_idx" ON "assessment_questions" USING btree ("assessment_id","sort_order");--> statement-breakpoint
CREATE INDEX "assessment_submissions_course_assessment_student_status_idx" ON "assessment_submissions" USING btree ("course_id","course_assessment_id","student_id","status");--> statement-breakpoint
CREATE INDEX "assessment_submissions_student_submitted_idx" ON "assessment_submissions" USING btree ("student_id","submitted_at");--> statement-breakpoint
CREATE INDEX "assessment_submissions_course_submitted_idx" ON "assessment_submissions" USING btree ("course_id","submitted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "assessment_submissions_one_in_progress_unique" ON "assessment_submissions" USING btree ("course_id","course_assessment_id","student_id") WHERE "assessment_submissions"."status" = 'in_progress';--> statement-breakpoint
CREATE INDEX "audit_logs_org_created_idx" ON "audit_logs" USING btree ("organization_id","created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_actor_created_idx" ON "audit_logs" USING btree ("actor_id","created_at");--> statement-breakpoint
CREATE INDEX "course_assessments_course_order_idx" ON "course_assessments" USING btree ("course_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "course_enrollments_course_user_unique" ON "course_enrollments" USING btree ("course_id","user_id");--> statement-breakpoint
CREATE INDEX "course_enrollments_user_idx" ON "course_enrollments" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "course_modules_course_order_idx" ON "course_modules" USING btree ("course_id","sort_order");--> statement-breakpoint
CREATE INDEX "courses_created_by_status_updated_idx" ON "courses" USING btree ("created_by","status","updated_at");--> statement-breakpoint
CREATE INDEX "courses_status_category_published_idx" ON "courses" USING btree ("status","category","published_at");--> statement-breakpoint
CREATE UNIQUE INDEX "courses_seo_slug_unique" ON "courses" USING btree ("seo_slug") WHERE "courses"."seo_slug" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_token_unique" ON "invitations" USING btree ("token");--> statement-breakpoint
CREATE INDEX "invitations_org_status_idx" ON "invitations" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "invitations_email_status_idx" ON "invitations" USING btree ("email","status");--> statement-breakpoint
CREATE INDEX "module_item_comments_item_created_idx" ON "module_item_comments" USING btree ("module_item_id","created_at");--> statement-breakpoint
CREATE INDEX "module_item_comments_course_idx" ON "module_item_comments" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX "module_items_module_order_idx" ON "module_items" USING btree ("module_id","sort_order");--> statement-breakpoint
CREATE INDEX "module_items_course_idx" ON "module_items" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX "notifications_user_read_created_idx" ON "notifications" USING btree ("user_id","read","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_members_org_user_unique" ON "organization_members" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "organization_members_user_idx" ON "organization_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_slug_unique" ON "organizations" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "rubric_criteria_assessment_order_idx" ON "rubric_criteria" USING btree ("assessment_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_token_hash_unique" ON "sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "sessions_user_last_seen_idx" ON "sessions" USING btree ("user_id","last_seen_at");--> statement-breakpoint
CREATE INDEX "sessions_expires_at_idx" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "users_username_unique" ON "users" USING btree ("username");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "users_name_username_idx" ON "users" USING btree ("name","username");--> statement-breakpoint
CREATE INDEX "users_password_reset_token_idx" ON "users" USING btree ("password_reset_token");