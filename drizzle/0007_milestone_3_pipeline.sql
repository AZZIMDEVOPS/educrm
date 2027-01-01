-- Milestone 3: Pipeline stage rules, offer lapse tracking, waitlist ordering, and admission number uniqueness

ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "pre_exit_stage" "application_stage";
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "waitlisted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "offer_lapsed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "document_types" ADD COLUMN IF NOT EXISTS "exempt_section_slugs" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
UPDATE "document_types"
SET "exempt_section_slugs" = ARRAY['pre-school']::text[]
WHERE "slug" = 'report_forms'
  AND COALESCE(array_length("exempt_section_slugs", 1), 0) = 0;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "applications_admission_number_unique_idx"
  ON "applications" ("admission_number")
  WHERE "admission_number" IS NOT NULL AND "stage" <> 'closed_duplicate';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "applications_waitlist_idx"
  ON "applications" ("intake_id", "grade_id", "waitlist_position")
  WHERE "stage" = 'waitlisted';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "applications_offer_expiry_idx"
  ON "applications" ("offer_expires_at")
  WHERE "stage" = 'offer_issued' AND "offer_lapsed_at" IS NULL;
