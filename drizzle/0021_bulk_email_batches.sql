-- Milestone 6c: Bulk email campaigns (Head of Admissions & Super Admin only)
-- Uses existing outbound_messages.is_bulk and outbound_messages.bulk_batch_id columns.

CREATE TABLE IF NOT EXISTS "bulk_email_batches" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "title" text NOT NULL,
  "template_key" text NOT NULL,
  "category" "template_category" NOT NULL DEFAULT 'service',
  "filters_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" text NOT NULL DEFAULT 'draft',
  "recipient_count" integer NOT NULL DEFAULT 0,
  "excluded_summary_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_by" uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "released_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "released_at" timestamp with time zone,
  "cancelled_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "cancelled_at" timestamp with time zone,
  "cancel_reason" text,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_messages_bulk_batch_status_idx"
  ON "outbound_messages" ("bulk_batch_id", "status")
  WHERE "bulk_batch_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "outbound_messages_bulk_batch_email_unique"
  ON "outbound_messages" ("bulk_batch_id", lower("to_email"))
  WHERE "bulk_batch_id" IS NOT NULL;
