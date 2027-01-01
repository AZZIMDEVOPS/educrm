ALTER TABLE "applications" ALTER COLUMN "section_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ALTER COLUMN "grade_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ALTER COLUMN "intake_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "is_part_finished" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "draft_token_hash" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "draft_created_family" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "draft_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "draft_consent_version" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "draft_consent_wording" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "draft_news_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "draft_consent_committed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "possible_duplicate_family_id" uuid;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "curriculum" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "child_age_text" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "pathway" text;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "referral_code_raw" text;--> statement-breakpoint
ALTER TABLE "touches" ADD COLUMN "utm_term" text;--> statement-breakpoint
ALTER TABLE "touches" ADD COLUMN "qr_code" text;--> statement-breakpoint
ALTER TABLE "touches" ADD COLUMN "event_code" text;--> statement-breakpoint
ALTER TABLE "touches" ADD COLUMN "referral_code_raw" text;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_possible_duplicate_family_id_families_id_fk" FOREIGN KEY ("possible_duplicate_family_id") REFERENCES "public"."families"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "applications_part_finished_idx" ON "applications" USING btree ("is_part_finished","draft_consent_committed_at","updated_at");--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_draft_token_hash_unique" UNIQUE("draft_token_hash");