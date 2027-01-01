-- Milestone 3 review fixes: case-insensitive unique admission numbers + offer expiry reminder tracking

ALTER TABLE "applications" ADD COLUMN IF NOT EXISTS "offer_expiry_reminded_at" timestamp with time zone;
--> statement-breakpoint
DROP INDEX IF EXISTS "applications_admission_number_unique_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "applications_admission_number_unique_idx"
  ON "applications" (LOWER(BTRIM("admission_number")))
  WHERE "admission_number" IS NOT NULL AND "stage" <> 'closed_duplicate';
