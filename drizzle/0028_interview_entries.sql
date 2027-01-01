-- 0028_interview_entries.sql
-- Daily learner admissions interview sheet that automatically rolls up into Weekly, Monthly, and Termly reports

CREATE TABLE IF NOT EXISTS "interview_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "interview_date" text NOT NULL,
  "learner_name" text NOT NULL,
  "parent_name" text NOT NULL DEFAULT '',
  "parent_phone" text,
  "section" text NOT NULL,
  "grade" text NOT NULL,
  "term_label" text NOT NULL,
  "outcome" text NOT NULL DEFAULT 'Completed',
  "remarks" text NOT NULL DEFAULT '',
  "recorded_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "recorded_by_name" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "interview_entries_date_idx" ON "interview_entries" ("interview_date" DESC);
CREATE INDEX IF NOT EXISTS "interview_entries_term_idx" ON "interview_entries" ("term_label", "interview_date" DESC);
CREATE INDEX IF NOT EXISTS "interview_entries_section_idx" ON "interview_entries" ("section", "grade");
