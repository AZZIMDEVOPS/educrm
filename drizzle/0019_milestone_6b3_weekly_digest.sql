-- Milestone 6b-3: Monday digest (RPT-08)
-- New tables only. Existing rows are not touched.

CREATE TABLE IF NOT EXISTS "digest_runs" (
  "week_start" date PRIMARY KEY NOT NULL,
  "figures_json" jsonb NOT NULL,
  "calculated_at" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW()
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "digest_deliveries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "week_start" date NOT NULL REFERENCES "digest_runs"("week_start") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "status" text NOT NULL DEFAULT 'pending',
  "to_email" text,
  "attempt_count" integer NOT NULL DEFAULT 0,
  "claimed_at" timestamptz,
  "sent_at" timestamptz,
  "delivery_mode" text,
  "external_message_id" text,
  "error_message" text,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT "digest_deliveries_status_check"
    CHECK ("status" IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'skipped'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "digest_deliveries_week_user_idx"
  ON "digest_deliveries" ("week_start", "user_id");
