-- 1. Set retention_months to 6 (keeping retention_cleanup_enabled = false so nothing is deleted automatically yet)
INSERT INTO "system_settings" ("key", "value", "description")
VALUES (
  'retention_months',
  '6'::jsonb,
  'Months before unsuccessful enquiries are deleted (when retention cleanup is enabled).'
)
ON CONFLICT ("key") DO UPDATE
SET "value" = '6'::jsonb,
    "updated_at" = now();--> statement-breakpoint

-- 2. Add Playgroup and Reception to Pre-school without touching existing PP1 / PP2 UUIDs or records
INSERT INTO "grades" ("section_id", "name", "sort_order", "is_active")
SELECT s."id", g."name", g."sort_order", true
FROM "sections" s
CROSS JOIN (
  VALUES ('Playgroup', 1), ('Reception', 2), ('PP1', 3), ('PP2', 4)
) AS g("name", "sort_order")
WHERE s."slug" = 'pre-school'
  AND NOT EXISTS (
    SELECT 1 FROM "grades" existing
    WHERE existing."section_id" = s."id" AND existing."name" = g."name"
  );--> statement-breakpoint

-- 3. Keep Pre-school grade ordering consistent: Playgroup (1), Reception (2), PP1 (3), PP2 (4)
UPDATE "grades"
SET "sort_order" = CASE "name"
  WHEN 'Playgroup' THEN 1
  WHEN 'Reception' THEN 2
  WHEN 'PP1' THEN 3
  WHEN 'PP2' THEN 4
  ELSE "sort_order"
END
WHERE "section_id" = (SELECT "id" FROM "sections" WHERE "slug" = 'pre-school' LIMIT 1);--> statement-breakpoint

-- 4. Ensure Senior school has Grades 10 to 12 in order without touching existing records
INSERT INTO "grades" ("section_id", "name", "sort_order", "is_active")
SELECT s."id", g."name", g."sort_order", true
FROM "sections" s
CROSS JOIN (
  VALUES ('Grade 10', 1), ('Grade 11', 2), ('Grade 12', 3)
) AS g("name", "sort_order")
WHERE s."slug" = 'senior'
  AND NOT EXISTS (
    SELECT 1 FROM "grades" existing
    WHERE existing."section_id" = s."id" AND existing."name" = g."name"
  );--> statement-breakpoint

-- 5. Seed capacity rows (0 places until confirmed) for any newly added grades across active intakes
INSERT INTO "capacities" ("intake_id", "grade_id", "places", "reserved", "enrolled")
SELECT i."id", g."id", 0, 0, 0
FROM "intakes" i
CROSS JOIN "grades" g
WHERE i."is_active" = true AND g."is_active" = true
ON CONFLICT ("intake_id", "grade_id") DO NOTHING;
