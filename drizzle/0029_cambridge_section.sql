-- Add "Cambridge Education" as a first-class school section (Cambridge Year 1 - Year 6)
INSERT INTO "sections" ("slug", "name", "sort_order", "is_active")
VALUES ('cambridge', 'Cambridge Education', 5, true)
ON CONFLICT ("slug") DO UPDATE
SET "name" = EXCLUDED."name",
    "sort_order" = EXCLUDED."sort_order",
    "is_active" = true;
--> statement-breakpoint

-- Reassign existing Cambridge Year 1-6 grades into the Cambridge Education section
UPDATE "grades"
SET "section_id" = (SELECT "id" FROM "sections" WHERE "slug" = 'cambridge' LIMIT 1),
    "sort_order" = CASE "name"
      WHEN 'Cambridge Year 1' THEN 1
      WHEN 'Cambridge Year 2' THEN 2
      WHEN 'Cambridge Year 3' THEN 3
      WHEN 'Cambridge Year 4' THEN 4
      WHEN 'Cambridge Year 5' THEN 5
      WHEN 'Cambridge Year 6' THEN 6
      ELSE "sort_order"
    END,
    "is_active" = true
WHERE "name" IN (
  'Cambridge Year 1',
  'Cambridge Year 2',
  'Cambridge Year 3',
  'Cambridge Year 4',
  'Cambridge Year 5',
  'Cambridge Year 6'
);
--> statement-breakpoint

-- Ensure all 6 Cambridge Year grades exist under Cambridge Education
INSERT INTO "grades" ("section_id", "name", "sort_order", "is_active")
SELECT s."id", g."name", g."sort_order", true
FROM "sections" s
CROSS JOIN (
  VALUES
    ('Cambridge Year 1', 1),
    ('Cambridge Year 2', 2),
    ('Cambridge Year 3', 3),
    ('Cambridge Year 4', 4),
    ('Cambridge Year 5', 5),
    ('Cambridge Year 6', 6)
) AS g("name", "sort_order")
WHERE s."slug" = 'cambridge'
  AND NOT EXISTS (
    SELECT 1 FROM "grades" existing
    WHERE existing."name" = g."name"
  );
--> statement-breakpoint

-- Keep existing applications & channel leads for Cambridge Year 1-6 aligned with the Cambridge Education section
UPDATE "applications" a
SET "section_id" = (SELECT "id" FROM "sections" WHERE "slug" = 'cambridge' LIMIT 1)
FROM "grades" g
WHERE a."grade_id" = g."id"
  AND g."section_id" = (SELECT "id" FROM "sections" WHERE "slug" = 'cambridge' LIMIT 1)
  AND (a."section_id" IS DISTINCT FROM g."section_id");
--> statement-breakpoint

UPDATE "channel_leads" cl
SET "section_id" = (SELECT "id" FROM "sections" WHERE "slug" = 'cambridge' LIMIT 1)
FROM "grades" g
WHERE cl."grade_id" = g."id"
  AND g."section_id" = (SELECT "id" FROM "sections" WHERE "slug" = 'cambridge' LIMIT 1)
  AND (cl."section_id" IS DISTINCT FROM g."section_id");
--> statement-breakpoint

-- Grant Cambridge Education section scope to staff accounts managing school sections
UPDATE "users"
SET "section_slugs" = array_append("section_slugs", 'cambridge')
WHERE 'primary' = ANY("section_slugs")
  AND NOT ('cambridge' = ANY("section_slugs"));
--> statement-breakpoint

-- Seed default places capacity for Cambridge Year 1-6 in active Cambridge Term 2, 2026-2027
INSERT INTO "capacities" ("intake_id", "grade_id", "places", "reserved", "enrolled")
SELECT i."id", g."id", 8, 0, 0
FROM "intakes" i
JOIN "grades" g ON g."section_id" = (SELECT "id" FROM "sections" WHERE "slug" = 'cambridge' LIMIT 1)
WHERE i."curriculum" = 'cambridge' AND i."year" = 2026 AND i."term" = 2
ON CONFLICT ("intake_id", "grade_id") DO NOTHING;
