-- 0026_sm_website_hr_leads.sql
-- Centralised SM Leads, Website Leads, Transfer History, and HR Recruitment (Staff Applications + Talent Pool + Encrypted Docs)

CREATE TABLE IF NOT EXISTS "sm_leads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "lead_code" text NOT NULL,
  "social_item_id" uuid REFERENCES "social_items"("id") ON DELETE SET NULL,
  "platform" text NOT NULL,
  "campaign_or_account" text NOT NULL DEFAULT '',
  "external_id" text,
  "received_at" timestamp with time zone NOT NULL DEFAULT now(),
  "full_name" text NOT NULL,
  "phone" text,
  "phone_normalised" text,
  "email" text,
  "interested_class" text,
  "grade_id" uuid REFERENCES "grades"("id") ON DELETE SET NULL,
  "intake_id" uuid REFERENCES "intakes"("id") ON DELETE SET NULL,
  "enquiry_message" text NOT NULL DEFAULT '',
  "source_url" text,
  "status" text NOT NULL DEFAULT 'New',
  "assigned_to" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "reviewed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "reviewed_at" timestamp with time zone,
  "review_notes" text NOT NULL DEFAULT '',
  "duplicate_of_lead_id" uuid,
  "duplicate_family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "transferred_destination" text,
  "transferred_family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "transferred_application_id" uuid REFERENCES "applications"("id") ON DELETE SET NULL,
  "transferred_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "transferred_at" timestamp with time zone,
  "raw_payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "sm_leads_code_idx" ON "sm_leads" ("lead_code");
CREATE UNIQUE INDEX IF NOT EXISTS "sm_leads_social_item_idx" ON "sm_leads" ("social_item_id") WHERE "social_item_id" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "sm_leads_platform_external_idx" ON "sm_leads" ("platform", "external_id") WHERE "external_id" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "sm_leads_status_received_idx" ON "sm_leads" ("status", "received_at" DESC);
CREATE INDEX IF NOT EXISTS "sm_leads_phone_idx" ON "sm_leads" ("phone_normalised");
CREATE INDEX IF NOT EXISTS "sm_leads_email_idx" ON "sm_leads" (lower("email"));

CREATE TABLE IF NOT EXISTS "website_leads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "submission_code" text NOT NULL,
  "received_at" timestamp with time zone NOT NULL DEFAULT now(),
  "origin_form" text NOT NULL,
  "source_url" text,
  "submission_type" text NOT NULL,
  "applicant_name" text NOT NULL,
  "child_name" text,
  "email" text,
  "phone" text,
  "phone_normalised" text,
  "interested_class_or_position" text,
  "preferred_visit_date" text,
  "message" text NOT NULL DEFAULT '',
  "assigned_department" text NOT NULL DEFAULT 'Admissions',
  "assigned_to" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "status" text NOT NULL DEFAULT 'Received',
  "processing_status" text NOT NULL DEFAULT 'pending',
  "processing_error" text,
  "destination_module" text,
  "destination_record_id" text,
  "destination_family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "destination_application_id" uuid REFERENCES "applications"("id") ON DELETE SET NULL,
  "duplicate_of_id" uuid,
  "raw_payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "website_leads_code_idx" ON "website_leads" ("submission_code");
CREATE INDEX IF NOT EXISTS "website_leads_type_received_idx" ON "website_leads" ("submission_type", "received_at" DESC);
CREATE INDEX IF NOT EXISTS "website_leads_dept_status_idx" ON "website_leads" ("assigned_department", "status");
CREATE INDEX IF NOT EXISTS "website_leads_phone_idx" ON "website_leads" ("phone_normalised");
CREATE INDEX IF NOT EXISTS "website_leads_email_idx" ON "website_leads" (lower("email"));

CREATE TABLE IF NOT EXISTS "lead_transfer_history" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "lead_source" text NOT NULL,
  "lead_id" uuid NOT NULL,
  "destination" text NOT NULL,
  "destination_record_id" text,
  "destination_reference" text,
  "status" text NOT NULL DEFAULT 'succeeded',
  "error_message" text,
  "performed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "performed_by_name" text NOT NULL DEFAULT 'System',
  "notes" text NOT NULL DEFAULT '',
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "lead_transfer_history_lead_idx" ON "lead_transfer_history" ("lead_source", "lead_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "hr_candidates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "candidate_code" text NOT NULL,
  "full_name" text NOT NULL,
  "email" text,
  "phone" text,
  "phone_normalised" text,
  "highest_qualification" text NOT NULL DEFAULT '',
  "specialisation" text NOT NULL DEFAULT '',
  "department_interest" text NOT NULL DEFAULT '',
  "years_experience" text NOT NULL DEFAULT '',
  "tsc_number" text,
  "summary" text NOT NULL DEFAULT '',
  "in_talent_pool" boolean NOT NULL DEFAULT false,
  "source" text NOT NULL DEFAULT 'Website',
  "source_website_lead_id" uuid REFERENCES "website_leads"("id") ON DELETE SET NULL,
  "internal_notes" text NOT NULL DEFAULT '',
  "assigned_to" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "hr_candidates_code_idx" ON "hr_candidates" ("candidate_code");
CREATE INDEX IF NOT EXISTS "hr_candidates_email_idx" ON "hr_candidates" (lower("email"));
CREATE INDEX IF NOT EXISTS "hr_candidates_phone_idx" ON "hr_candidates" ("phone_normalised");
CREATE INDEX IF NOT EXISTS "hr_candidates_talent_pool_idx" ON "hr_candidates" ("in_talent_pool", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "hr_job_applications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "application_code" text NOT NULL,
  "candidate_id" uuid NOT NULL REFERENCES "hr_candidates"("id") ON DELETE CASCADE,
  "job_position" text NOT NULL,
  "department" text NOT NULL DEFAULT 'Academic',
  "status" text NOT NULL DEFAULT 'New Application',
  "assigned_to" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "internal_notes" text NOT NULL DEFAULT '',
  "source_website_lead_id" uuid REFERENCES "website_leads"("id") ON DELETE SET NULL,
  "applied_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "hr_job_applications_code_idx" ON "hr_job_applications" ("application_code");
CREATE UNIQUE INDEX IF NOT EXISTS "hr_job_applications_cand_pos_idx" ON "hr_job_applications" ("candidate_id", lower("job_position"));
CREATE INDEX IF NOT EXISTS "hr_job_applications_status_idx" ON "hr_job_applications" ("status", "applied_at" DESC);

CREATE TABLE IF NOT EXISTS "hr_candidate_documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "candidate_id" uuid NOT NULL REFERENCES "hr_candidates"("id") ON DELETE CASCADE,
  "job_application_id" uuid REFERENCES "hr_job_applications"("id") ON DELETE SET NULL,
  "doc_type" text NOT NULL DEFAULT 'cv',
  "original_filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "storage_path" text NOT NULL,
  "encryption_iv" text NOT NULL,
  "encryption_auth_tag" text NOT NULL,
  "uploaded_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "hr_candidate_docs_candidate_idx" ON "hr_candidate_documents" ("candidate_id", "created_at" DESC);
