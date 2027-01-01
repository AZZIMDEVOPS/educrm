-- Consent to keep a child's religion and health answers (not used again in this migration)
ALTER TYPE "public"."consent_purpose" ADD VALUE IF NOT EXISTS 'child_religion_health';
--> statement-breakpoint
-- Full online application form with a private link the family can come back to (APP-01 to APP-05)
CREATE TABLE IF NOT EXISTS "application_forms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "application_id" uuid NOT NULL REFERENCES "applications"("id") ON DELETE CASCADE,
  "status" text DEFAULT 'not_started' NOT NULL,
  "answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "sensitive_encrypted" text,
  "token_hash" text,
  "token_encrypted" text,
  "link_expires_at" timestamp with time zone,
  "started_at" timestamp with time zone,
  "last_saved_at" timestamp with time zone,
  "last_saved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "submitted_at" timestamp with time zone,
  "submitted_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "declaration_name" text,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "application_forms_status_check" CHECK ("status" IN ('not_started', 'in_progress', 'submitted'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "application_forms_application_idx" ON "application_forms" ("application_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "application_forms_token_idx" ON "application_forms" ("token_hash");
--> statement-breakpoint
ALTER TABLE "application_forms" ADD COLUMN IF NOT EXISTS "website_start" text CHECK ("website_start" IN ('new_family', 'known_family'));
--> statement-breakpoint
ALTER TABLE "application_forms" ADD COLUMN IF NOT EXISTS "link_from_staff" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "uploaded_by_family" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Papers the school's own form asks for. Settings > Document rules can make them required.
INSERT INTO "document_types" ("slug", "name", "required_before_stage", "exempt_section_slugs", "sort_order", "is_active")
VALUES
  ('leaving_certificate', 'Leaving certificate or letter from current school', NULL, '{pre-school,senior}', 5, true),
  ('kjsea_result', 'KJSEA result slip', NULL, '{pre-school,primary,junior}', 6, true),
  ('kpsea_certificate', 'KPSEA certificate', NULL, '{pre-school,primary,junior}', 7, true)
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint
INSERT INTO "templates" ("slug", "name", "language", "category", "version", "subject", "body", "merge_fields", "approval_status", "is_active")
VALUES
(
  'application_link',
  'Link to the application form',
  'en',
  'service',
  1,
  'Application form for {{child_name}} at Moi Educational Centre ({{reference}})',
  E'Dear {{guardian_name}},\n\nHere is your private link to the application form for {{child_name}}, for {{grade}} ({{intake}}):\n\n{{application_link}}\n\nThe form saves as you go, so you can stop and come back to it with the same link. You can also use it to add documents.\n\nThe link opens your form without a password, so please share it only with someone who is helping you apply.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','application_link','officer_name'],
  'awaiting_approval',
  true
),
(
  'application_link',
  'Kiungo cha fomu ya maombi',
  'sw',
  'service',
  1,
  'Fomu ya maombi ya {{child_name}} – Moi Educational Centre ({{reference}})',
  E'Habari {{guardian_name}},\n\nHiki ni kiungo chako binafsi cha fomu ya maombi ya {{child_name}}, kwa {{grade}} ({{intake}}):\n\n{{application_link}}\n\nFomu hujihifadhi unapoijaza, kwa hivyo unaweza kusimama na kuendelea baadaye kwa kiungo hicho hicho. Unaweza pia kukitumia kuongeza nyaraka.\n\nKiungo hiki hufungua fomu yako bila nenosiri, kwa hivyo tafadhali mpe tu mtu anayekusaidia kutuma maombi.\n\nKwa heshima,\n{{officer_name}}\nOfisi ya Udahili, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','application_link','officer_name'],
  'awaiting_approval',
  true
)
ON CONFLICT ("slug", "language", "version") DO NOTHING;
