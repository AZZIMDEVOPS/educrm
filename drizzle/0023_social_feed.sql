-- Social media feed: page connections, incoming comments and messages, and the response target.
-- Secrets are stored encrypted with FILE_ENCRYPTION_KEY (AES-256-GCM) and never returned to clients.

CREATE TABLE IF NOT EXISTS "social_connections" (
  "platform" text PRIMARY KEY NOT NULL,
  "enabled" boolean NOT NULL DEFAULT false,
  "page_name" text,
  "account_id" text,
  "token_encrypted" text,
  "refresh_token_encrypted" text,
  "client_id" text,
  "client_secret_encrypted" text,
  "token_expires_at" timestamptz,
  "connected_at" timestamptz,
  "read_until" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "last_attempt_at" timestamptz,
  "last_success_at" timestamptz,
  "consecutive_failures" integer NOT NULL DEFAULT 0,
  "last_error" text,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "social_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "platform" text NOT NULL,
  "kind" text NOT NULL,
  "external_id" text NOT NULL,
  "author_external_id" text,
  "author_name" text,
  "body_text" text,
  "permalink" text,
  "post_text" text,
  "occurred_at" timestamptz NOT NULL,
  "score" integer NOT NULL DEFAULT 0,
  "decision" text NOT NULL,
  "reasons" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "detected" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" text NOT NULL,
  "review_note" text,
  "candidate_family_ids" text[] NOT NULL DEFAULT '{}',
  "family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "application_id" uuid REFERENCES "applications"("id") ON DELETE SET NULL,
  "activity_id" uuid REFERENCES "activities"("id") ON DELETE SET NULL,
  "entered_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "sorted_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "sorted_at" timestamptz,
  "replied_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "replied_at" timestamptz,
  "content_purged_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "social_items_platform_external_idx"
  ON "social_items" ("platform", "external_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "social_items_status_occurred_idx"
  ON "social_items" ("status", "occurred_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "social_items_author_idx"
  ON "social_items" ("platform", "author_external_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "social_items_family_idx"
  ON "social_items" ("family_id");
--> statement-breakpoint

INSERT INTO "channel_sla_targets" ("channel", "target_working_minutes", "warning_threshold_percent")
VALUES ('social_media', 240, 75)
ON CONFLICT ("channel") DO NOTHING;
