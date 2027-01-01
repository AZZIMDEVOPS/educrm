-- 0027_channel_leads.sql
-- Centralised capture for Activations, Billboards, QR Codes & Promos, Walk-Ins, and Admissions Contact Number Calls

CREATE TABLE IF NOT EXISTS "channel_leads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "lead_code" text NOT NULL,
  "channel_type" text NOT NULL,
  "captured_at" timestamp with time zone NOT NULL DEFAULT now(),
  "parent_name" text NOT NULL,
  "phone" text NOT NULL,
  "phone_normalised" text,
  "email" text,
  "child_name" text,
  "section_id" uuid REFERENCES "sections"("id") ON DELETE SET NULL,
  "section_name" text,
  "grade_id" uuid REFERENCES "grades"("id") ON DELETE SET NULL,
  "grade_name" text,
  "intake_id" uuid REFERENCES "intakes"("id") ON DELETE SET NULL,
  "intake_name" text,
  "source_detail" text NOT NULL DEFAULT '',
  "handled_by_name" text,
  "notes" text NOT NULL DEFAULT '',
  "status" text NOT NULL DEFAULT 'Pushed to Inquiries',
  "sync_error" text,
  "family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "application_id" uuid REFERENCES "applications"("id") ON DELETE SET NULL,
  "application_reference" text,
  "duplicate_family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "channel_leads_code_idx" ON "channel_leads" ("lead_code");
CREATE INDEX IF NOT EXISTS "channel_leads_type_captured_idx" ON "channel_leads" ("channel_type", "captured_at" DESC);
CREATE INDEX IF NOT EXISTS "channel_leads_phone_idx" ON "channel_leads" ("phone_normalised");
CREATE INDEX IF NOT EXISTS "channel_leads_app_idx" ON "channel_leads" ("application_id");
