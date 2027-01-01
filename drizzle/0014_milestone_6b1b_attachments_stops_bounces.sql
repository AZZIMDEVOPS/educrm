-- Milestone 6b-1b: Attachments, Stop Words, Bounces, and Reply Threading

ALTER TABLE "outbound_messages"
  ADD COLUMN IF NOT EXISTS "reply_to_inbound_email_id" uuid REFERENCES "inbound_emails"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "bounce_code" text;

ALTER TABLE "email_outbox"
  ADD COLUMN IF NOT EXISTS "in_reply_to" text,
  ADD COLUMN IF NOT EXISTS "references_header" text;

ALTER TABLE "test_inbox"
  ADD COLUMN IF NOT EXISTS "attachments_json" jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "inbound_emails"
  ADD COLUMN IF NOT EXISTS "stop_word_hint" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "stop_word_triggered" boolean NOT NULL DEFAULT false;

ALTER TABLE "applications"
  ADD COLUMN IF NOT EXISTS "first_response_reopened_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "first_response_reopened_reason" text,
  ADD COLUMN IF NOT EXISTS "first_response_outbound_message_id" uuid REFERENCES "outbound_messages"("id") ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS "inbound_attachments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "inbound_email_id" uuid NOT NULL REFERENCES "inbound_emails"("id") ON DELETE CASCADE,
  "family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "original_filename" text NOT NULL,
  "mime_type" text NOT NULL,
  "size_bytes" integer NOT NULL,
  "storage_key" text,
  "sha256" text,
  "status" text NOT NULL DEFAULT 'unfiled',
  "block_reason" text,
  "virus_scanned" boolean NOT NULL DEFAULT false,
  "no_health_disciplinary_confirmed" boolean NOT NULL DEFAULT false,
  "filed_document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL,
  "filed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "filed_at" timestamp with time zone,
  "discarded_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "discarded_at" timestamp with time zone,
  "warned_60d_at" timestamp with time zone,
  "deleted_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "inbound_attachments_email_idx"
  ON "inbound_attachments" ("inbound_email_id");
CREATE INDEX IF NOT EXISTS "inbound_attachments_family_idx"
  ON "inbound_attachments" ("family_id");
CREATE INDEX IF NOT EXISTS "inbound_attachments_status_created_idx"
  ON "inbound_attachments" ("status", "created_at");

CREATE TABLE IF NOT EXISTS "email_bounces" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email_normalised" text NOT NULL,
  "outbound_message_id" uuid REFERENCES "outbound_messages"("id") ON DELETE SET NULL,
  "inbound_email_id" uuid REFERENCES "inbound_emails"("id") ON DELETE SET NULL,
  "family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "application_id" uuid REFERENCES "applications"("id") ON DELETE SET NULL,
  "bounce_type" text NOT NULL,
  "smtp_code" text,
  "diagnostic" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "email_bounces_email_created_idx"
  ON "email_bounces" ("email_normalised", "created_at");
CREATE INDEX IF NOT EXISTS "email_bounces_outbound_idx"
  ON "email_bounces" ("outbound_message_id");

CREATE TABLE IF NOT EXISTS "email_address_blocks" (
  "email_normalised" text PRIMARY KEY NOT NULL,
  "bounce_id" uuid REFERENCES "email_bounces"("id") ON DELETE SET NULL,
  "smtp_code" text,
  "reason" text NOT NULL,
  "blocked_at" timestamp with time zone DEFAULT now() NOT NULL,
  "cleared_at" timestamp with time zone,
  "cleared_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "cleared_reason" text
);
