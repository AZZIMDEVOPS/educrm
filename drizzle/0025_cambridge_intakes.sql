-- Dual academic calendar support: CBC (Jan-Dec) and Cambridge British International (Sep-Aug).

ALTER TABLE "intakes" ADD COLUMN IF NOT EXISTS "curriculum" text NOT NULL DEFAULT 'cbc';
DROP INDEX IF EXISTS "intakes_year_term_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "intakes_curriculum_year_term_idx" ON "intakes" ("curriculum", "year", "term");
