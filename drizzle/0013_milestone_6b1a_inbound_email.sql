-- Milestone 6b-1a: Fake inbox, inbound email reading, filtering, matching, new enquiries, redaction, and nullable guardian phone
-- Existing rows are preserved without modification.

ALTER TABLE "guardians"
  ALTER COLUMN "phone_primary" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "contact_basis" text,
  ADD COLUMN IF NOT EXISTS "contact_basis_at" timestamptz;
--> statement-breakpoint

ALTER TABLE "email_outbox"
  ADD COLUMN IF NOT EXISTS "rfc_message_id" text;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "test_inbox" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "provider_message_id" text NOT NULL UNIQUE,
  "rfc_message_id" text,
  "in_reply_to" text,
  "references_header" text[] NOT NULL DEFAULT '{}',
  "from_email" text NOT NULL,
  "from_name" text,
  "to_email" text,
  "subject" text NOT NULL,
  "body_text" text NOT NULL,
  "headers_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "received_at" timestamptz NOT NULL DEFAULT NOW(),
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "test_inbox_received_idx"
  ON "test_inbox" ("received_at" ASC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "inbound_emails" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "provider" text NOT NULL DEFAULT 'fake',
  "provider_message_id" text NOT NULL UNIQUE,
  "rfc_message_id" text,
  "in_reply_to" text,
  "references_header" text[] NOT NULL DEFAULT '{}',
  "from_email" text NOT NULL,
  "from_name" text,
  "to_email" text,
  "subject" text NOT NULL,
  "body_text" text,
  "received_at" timestamptz NOT NULL,
  "status" text NOT NULL,
  "filter_reason" text,
  "failure_count" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "sender_not_on_record" boolean NOT NULL DEFAULT false,
  "reference_hint" text,
  "candidate_family_ids" text[] NOT NULL DEFAULT '{}',
  "family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "application_id" uuid REFERENCES "applications"("id") ON DELETE SET NULL,
  "activity_id" uuid REFERENCES "activities"("id") ON DELETE SET NULL,
  "owner_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "needs_reply" boolean NOT NULL DEFAULT false,
  "replied_at" timestamptz,
  "matched_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "matched_at" timestamptz,
  "redacted_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "redacted_at" timestamptz,
  "redacted_note" text,
  "content_purged_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_emails_status_received_idx"
  ON "inbound_emails" ("status", "received_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_emails_family_idx"
  ON "inbound_emails" ("family_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_emails_owner_reply_idx"
  ON "inbound_emails" ("owner_id", "needs_reply");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "inbound_emails_rfc_id_idx"
  ON "inbound_emails" ("rfc_message_id");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "mailbox_sync_state" (
  "provider" text PRIMARY KEY NOT NULL,
  "cursor" text,
  "last_attempt_at" timestamptz,
  "last_success_at" timestamptz,
  "consecutive_failures" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);
