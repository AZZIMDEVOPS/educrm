-- Visit calendar (VIS-02): visiting times with a limited number of places.
-- Existing visits are kept as they are; they simply have no visiting time.

CREATE TABLE IF NOT EXISTS "visit_slots" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "type" "visit_type" NOT NULL,
  "starts_at" timestamptz NOT NULL,
  "ends_at" timestamptz NOT NULL,
  "capacity" integer NOT NULL,
  "host_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "note" text,
  "is_open" boolean NOT NULL DEFAULT true,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "updated_at" timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT "visit_slots_capacity_check" CHECK ("capacity" >= 1),
  CONSTRAINT "visit_slots_times_check" CHECK ("ends_at" > "starts_at")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "visit_slots_starts_idx"
  ON "visit_slots" ("starts_at");
--> statement-breakpoint

ALTER TABLE "visits"
  ADD COLUMN IF NOT EXISTS "slot_id" uuid REFERENCES "visit_slots"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "visits_slot_idx"
  ON "visits" ("slot_id");
