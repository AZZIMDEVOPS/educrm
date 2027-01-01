-- Data requests (DPA-05): how each request arrived, the identity check, and who closed it
ALTER TABLE "data_requests"
  ADD COLUMN IF NOT EXISTS "received_via" text NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS "details" text,
  ADD COLUMN IF NOT EXISTS "identity_checked_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "identity_checked_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "identity_note" text,
  ADD COLUMN IF NOT EXISTS "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "closed_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone NOT NULL DEFAULT now();
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_requests_status_due_idx" ON "data_requests" ("status", "due_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_requests_family_idx" ON "data_requests" ("family_id");
