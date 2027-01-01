ALTER TYPE "public"."application_stage" ADD VALUE IF NOT EXISTS 'closed_duplicate';--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "uploaded_at" timestamp with time zone;--> statement-breakpoint
UPDATE "documents" SET "uploaded_at" = "updated_at" WHERE "storage_path" IS NOT NULL AND "uploaded_at" IS NULL;--> statement-breakpoint
WITH ranked AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY LEAST("source_family_id", "target_family_id"), GREATEST("source_family_id", "target_family_id")
           ORDER BY "created_at" ASC
         ) AS rn
  FROM "merge_requests"
  WHERE "status" = 'pending'
)
UPDATE "merge_requests"
SET "status" = 'rejected',
    "review_note" = 'Superseded duplicate pending request',
    "reviewed_at" = now()
WHERE "id" IN (SELECT "id" FROM ranked WHERE rn > 1);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "merge_requests_pending_pair_idx"
  ON "merge_requests" (LEAST("source_family_id", "target_family_id"), GREATEST("source_family_id", "target_family_id"))
  WHERE "status" = 'pending';
