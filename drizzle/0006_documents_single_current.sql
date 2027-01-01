-- 1. Remove empty "missing" placeholder rows where an uploaded file already exists for the same (application_id, document_type_id).
--    Never touches any row with a real uploaded file (storage_path IS NOT NULL).
DELETE FROM "documents" d
WHERE d."storage_path" IS NULL
  AND EXISTS (
    SELECT 1 FROM "documents" u
    WHERE u."application_id" = d."application_id"
      AND u."document_type_id" = d."document_type_id"
      AND u."storage_path" IS NOT NULL
  );--> statement-breakpoint

-- 2. If an (application_id, document_type_id) has uploaded file(s) but no is_current = true row,
--    promote the latest uploaded version to is_current = true.
WITH needs_current AS (
  SELECT DISTINCT ON ("application_id", "document_type_id") "id"
  FROM "documents" d
  WHERE d."storage_path" IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM "documents" c
      WHERE c."application_id" = d."application_id"
        AND c."document_type_id" = d."document_type_id"
        AND c."is_current" = true
    )
  ORDER BY "application_id", "document_type_id", "version" DESC, COALESCE("uploaded_at", "updated_at") DESC
)
UPDATE "documents"
SET "is_current" = true
WHERE "id" IN (SELECT "id" FROM needs_current);--> statement-breakpoint

-- 3. If any (application_id, document_type_id) still has >1 is_current = true rows,
--    keep only the highest uploaded version (or newest row) as is_current = true.
WITH ranked_current AS (
  SELECT "id",
         ROW_NUMBER() OVER (
           PARTITION BY "application_id", "document_type_id"
           ORDER BY ("storage_path" IS NOT NULL) DESC, "version" DESC, COALESCE("uploaded_at", "updated_at") DESC
         ) AS rn
  FROM "documents"
  WHERE "is_current" = true
)
UPDATE "documents"
SET "is_current" = false
WHERE "id" IN (SELECT "id" FROM ranked_current WHERE rn > 1);--> statement-breakpoint

-- 4. Enforce at the database level: at most ONE current row per (application_id, document_type_id).
CREATE UNIQUE INDEX IF NOT EXISTS "documents_one_current_per_type_idx"
  ON "documents" ("application_id", "document_type_id")
  WHERE "is_current" = true;
