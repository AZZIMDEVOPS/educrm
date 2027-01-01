-- Milestone 4: My day (tasks, response clocks, stage task templates, in-app alerts, Kenyan holidays 2026-2027)

ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "first_response_status" text DEFAULT 'measured' NOT NULL;
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "sla_warning_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "stalled_flagged_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "task_kind" text DEFAULT 'manual' NOT NULL;
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "template_key" text;
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN IF NOT EXISTS "reminded_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "stage_task_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "stage" "application_stage" NOT NULL,
  "task_type" text DEFAULT 'call' NOT NULL,
  "title_template" text NOT NULL,
  "due_working_days" integer DEFAULT 1 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "in_app_alerts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "recipient_role" text NOT NULL,
  "recipient_user_id" uuid REFERENCES "users"("id") ON DELETE CASCADE,
  "application_id" uuid,
  "family_id" uuid,
  "kind" text NOT NULL,
  "message" text NOT NULL,
  "dedupe_key" text NOT NULL UNIQUE,
  "acknowledged_at" timestamp with time zone,
  "acknowledged_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "in_app_alerts_role_ack_idx"
  ON "in_app_alerts" ("recipient_role", "acknowledged_at", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_kind_app_idx"
  ON "tasks" ("application_id", "task_kind", "status");
--> statement-breakpoint
-- Safe backfill for existing applications: NEVER invent first_responded_at.
-- 1) Applications already past 'new' without a measured response are marked 'not_measured'.
UPDATE "applications"
SET "first_response_status" = 'not_measured'
WHERE "stage" <> 'new'
  AND "first_responded_at" IS NULL
  AND "first_response_status" = 'measured';
--> statement-breakpoint
-- 2) Open 'new' applications with no clock (or an old unmeasured clock) start from migration time and are marked 'backfilled_clock' so reports can exclude them.
UPDATE "applications"
SET "first_response_status" = 'backfilled_clock',
    "first_response_due_at" = NOW() + interval '4 hours'
WHERE "stage" = 'new'
  AND "first_responded_at" IS NULL
  AND ("first_response_due_at" IS NULL OR "first_response_due_at" < NOW())
  AND "first_response_status" = 'measured';
--> statement-breakpoint
-- Preload Kenyan public holidays (2026 & 2027), including observed Mondays when a holiday falls on a Sunday
INSERT INTO "public_holidays" ("holiday_date", "name") VALUES
  ('2026-01-01', 'New Year''s Day'),
  ('2026-04-03', 'Good Friday'),
  ('2026-04-06', 'Easter Monday'),
  ('2026-05-01', 'Labour Day'),
  ('2026-06-01', 'Madaraka Day'),
  ('2026-10-10', 'Mazingira Day'),
  ('2026-10-20', 'Mashujaa Day'),
  ('2026-12-12', 'Jamhuri Day'),
  ('2026-12-25', 'Christmas Day'),
  ('2026-12-26', 'Boxing Day'),
  ('2027-01-01', 'New Year''s Day'),
  ('2027-03-26', 'Good Friday'),
  ('2027-03-29', 'Easter Monday'),
  ('2027-05-01', 'Labour Day'),
  ('2027-06-01', 'Madaraka Day'),
  ('2027-10-10', 'Mazingira Day'),
  ('2027-10-11', 'Mazingira Day (Observed)'),
  ('2027-10-20', 'Mashujaa Day'),
  ('2027-12-12', 'Jamhuri Day'),
  ('2027-12-13', 'Jamhuri Day (Observed)'),
  ('2027-12-25', 'Christmas Day'),
  ('2027-12-26', 'Boxing Day'),
  ('2027-12-27', 'Boxing Day (Observed)')
ON CONFLICT ("holiday_date") DO NOTHING;
--> statement-breakpoint
-- Seed default stage task templates if table is empty
INSERT INTO "stage_task_templates" ("stage", "task_type", "title_template", "due_working_days", "is_active", "sort_order")
SELECT v.stage::application_stage, v.task_type, v.title_template, v.due_working_days, true, v.sort_order
FROM (VALUES
  ('application_started', 'call', 'Follow up on incomplete application for {{child}}', 2, 1),
  ('interview_or_assessment', 'call', 'Confirm assessment date and documents for {{child}}', 1, 2),
  ('accepted', 'other', 'Create {{child}} in OnlineSMIS and record admission number', 1, 3)
) AS v(stage, task_type, title_template, due_working_days, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM "stage_task_templates");
--> statement-breakpoint
-- Mark same-day channels explicitly as 0 ("Same working day") so Settings and the clock stay in sync
UPDATE "channel_sla_targets"
SET "target_working_minutes" = 0
WHERE "channel" IN ('telephone', 'walk_in', 'open_day', 'other_manual')
  AND "target_working_minutes" = 480;
