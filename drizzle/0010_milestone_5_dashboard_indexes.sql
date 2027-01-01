-- Milestone 5: Composite indexes for fast Dashboard & admissions reports at 5,000+ applications

CREATE INDEX IF NOT EXISTS "applications_dashboard_scope_idx"
  ON "applications" ("intake_id", "stage", "section_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "applications_owner_response_idx"
  ON "applications" ("owner_id", "stage", "first_response_status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stage_changes_app_to_stage_idx"
  ON "stage_changes" ("application_id", "to_stage");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "activities_created_type_idx"
  ON "activities" ("created_at" DESC, "type");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tasks_overdue_lookup_idx"
  ON "tasks" ("status", "owner_id", "due_at");
