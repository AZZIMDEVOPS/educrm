-- Milestone 6a: Email messaging, versioned templates, approval queue, quiet hours, stop links, and test outbox
-- Note: ALTER TYPE ADD VALUE statements do not reference the newly added values in the same transaction.

ALTER TYPE "message_status" ADD VALUE IF NOT EXISTS 'scheduled';
--> statement-breakpoint
ALTER TYPE "message_status" ADD VALUE IF NOT EXISTS 'sending';
--> statement-breakpoint
ALTER TYPE "message_status" ADD VALUE IF NOT EXISTS 'cancelled';
--> statement-breakpoint
ALTER TYPE "message_status" ADD VALUE IF NOT EXISTS 'bounced';
--> statement-breakpoint
ALTER TYPE "message_status" ADD VALUE IF NOT EXISTS 'uncertain';
--> statement-breakpoint

ALTER TABLE "templates"
  ADD COLUMN IF NOT EXISTS "approval_status" text NOT NULL DEFAULT 'awaiting_approval',
  ADD COLUMN IF NOT EXISTS "approved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "approved_at" timestamptz;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "templates_slug_lang_ver_idx"
  ON "templates" ("slug", "language", "version");
--> statement-breakpoint

ALTER TABLE "outbound_messages"
  ADD COLUMN IF NOT EXISTS "owner_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "to_email" text,
  ADD COLUMN IF NOT EXISTS "language" text NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS "message_kind" text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS "counts_as_human_reply" boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "template_edited" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "content_hash" text,
  ADD COLUMN IF NOT EXISTS "scheduled_reason" text,
  ADD COLUMN IF NOT EXISTS "visit_id" uuid REFERENCES "visits"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "visit_starts_at_snapshot" timestamptz,
  ADD COLUMN IF NOT EXISTS "offer_expires_at_snapshot" timestamptz,
  ADD COLUMN IF NOT EXISTS "missing_doc_type_ids" text[],
  ADD COLUMN IF NOT EXISTS "attachment_document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "attachment_has_draft_footer" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "is_bulk" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "bulk_batch_id" uuid,
  ADD COLUMN IF NOT EXISTS "idempotency_key" text UNIQUE,
  ADD COLUMN IF NOT EXISTS "send_lock_token" uuid,
  ADD COLUMN IF NOT EXISTS "send_locked_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "attempt_count" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "next_retry_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "cancelled_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "cancelled_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "cancel_reason" text,
  ADD COLUMN IF NOT EXISTS "bounced_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "bounce_reason" text,
  ADD COLUMN IF NOT EXISTS "in_reply_to" text,
  ADD COLUMN IF NOT EXISTS "references_header" text,
  ADD COLUMN IF NOT EXISTS "updated_at" timestamptz NOT NULL DEFAULT NOW();
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_messages_owner_status_idx"
  ON "outbound_messages" ("owner_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_messages_scheduled_idx"
  ON "outbound_messages" ("status", "scheduled_after");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_messages_retry_idx"
  ON "outbound_messages" ("status", "next_retry_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_messages_visit_idx"
  ON "outbound_messages" ("visit_id");
--> statement-breakpoint

-- Backfill owner_id and to_email on any pre-existing outbound_messages rows
UPDATE "outbound_messages" om
SET "owner_id" = f."owner_id"
FROM "families" f
WHERE om."family_id" = f."id" AND om."owner_id" IS NULL;
--> statement-breakpoint
UPDATE "outbound_messages" om
SET "to_email" = g."email"
FROM "guardians" g
WHERE om."guardian_id" = g."id" AND om."to_email" IS NULL AND g."email" IS NOT NULL;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "guardian_stop_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "guardian_id" uuid NOT NULL REFERENCES "guardians"("id") ON DELETE CASCADE,
  "email_normalised" text NOT NULL,
  "token_hash" text NOT NULL UNIQUE,
  "outbound_message_id" uuid REFERENCES "outbound_messages"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW(),
  "used_at" timestamptz
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "guardian_stop_tokens_email_idx"
  ON "guardian_stop_tokens" ("email_normalised");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "email_opt_outs" (
  "email_normalised" text PRIMARY KEY NOT NULL,
  "guardian_id" uuid REFERENCES "guardians"("id") ON DELETE SET NULL,
  "family_id" uuid REFERENCES "families"("id") ON DELETE SET NULL,
  "source" text NOT NULL DEFAULT 'stop_link',
  "opted_out_at" timestamptz NOT NULL DEFAULT NOW()
);
--> statement-breakpoint

-- Seed email_opt_outs from any guardians already marked opted_out_all = true
INSERT INTO "email_opt_outs" ("email_normalised", "guardian_id", "family_id", "source", "opted_out_at")
SELECT DISTINCT ON (LOWER(TRIM("email")))
  LOWER(TRIM("email")),
  "id",
  "family_id",
  'staff_recorded',
  COALESCE("opted_out_at", NOW())
FROM "guardians"
WHERE "opted_out_all" = true AND "email" IS NOT NULL AND TRIM("email") <> ''
ON CONFLICT ("email_normalised") DO NOTHING;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "email_outbox" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "outbound_message_id" uuid REFERENCES "outbound_messages"("id") ON DELETE SET NULL,
  "to_email" text NOT NULL,
  "from_email" text NOT NULL,
  "subject" text NOT NULL,
  "body_text" text NOT NULL,
  "body_html" text,
  "attachment_document_id" uuid REFERENCES "documents"("id") ON DELETE SET NULL,
  "attachment_filename" text,
  "attachment_bytes" integer,
  "stop_url" text,
  "delivery_mode" text NOT NULL DEFAULT 'outbox',
  "created_at" timestamptz NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "email_outbox_created_idx"
  ON "email_outbox" ("created_at" DESC);
--> statement-breakpoint

-- System document type for generated offer letters (not required before offer_issued)
INSERT INTO "document_types" ("slug", "name", "required_before_stage", "exempt_section_slugs", "sort_order", "is_active")
VALUES ('offer_letter', 'Offer letter', NULL, '{}', 90, true)
ON CONFLICT ("slug") DO NOTHING;
--> statement-breakpoint

-- Default quiet hours setting (9 PM to 7 AM Nairobi time, pause on public holidays, pause on Sundays off by default)
INSERT INTO "system_settings" ("key", "value", "description")
VALUES (
  'quiet_hours',
  '{"start":"21:00","end":"07:00","pauseOnHolidays":true,"pauseOnSundays":false}'::jsonb,
  'Quiet hours window (Africa/Nairobi), public holiday pause, and optional Sunday pause'
)
ON CONFLICT ("key") DO NOTHING;
--> statement-breakpoint

-- Starter templates in English and Kiswahili (all awaiting school approval; no fees or policy facts)
INSERT INTO "templates" ("slug", "name", "language", "category", "version", "subject", "body", "merge_fields", "approval_status", "is_active")
VALUES
(
  'enquiry_thank_you',
  'Thank you for enquiring',
  'en',
  'service',
  1,
  'Your enquiry for {{child_name}} at Moi Educational Centre ({{reference}})',
  E'Dear {{guardian_name}},\n\nThank you for getting in touch with Moi Educational Centre about {{child_name}} for {{grade}} ({{intake}}). Your reference number is {{reference}}.\n\nI am looking after your enquiry and will be happy to answer your questions and arrange a visit when you are ready.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','officer_name'],
  'awaiting_approval',
  true
),
(
  'enquiry_thank_you',
  'Asante kwa kuwasiliana nasi',
  'sw',
  'service',
  1,
  'Ombi lako la maelezo kwa {{child_name}} – Moi Educational Centre ({{reference}})',
  E'Habari {{guardian_name}},\n\nAsante kwa kuwasiliana na Moi Educational Centre kuhusu {{child_name}} kwa {{grade}} ({{intake}}). Nambari yako ya kumbukumbu ni {{reference}}.\n\nNinashughulikia ombi lako na nitafurahi kujibu maswali yako na kupanga ziara shuleni utakapokuwa tayari.\n\nKwa heshima,\n{{officer_name}}\nOfisi ya Udahili, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','officer_name'],
  'awaiting_approval',
  true
),
(
  'visit_confirmation',
  'Visit confirmation',
  'en',
  'service',
  1,
  'Your {{visit_type}} at Moi Educational Centre on {{visit_date}}',
  E'Dear {{guardian_name}},\n\nWe look forward to welcoming you and {{child_name}} for your {{visit_type}} on {{visit_date}} at {{visit_time}}.\n\nPlease let us know if you need to change the date or time.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
  ARRAY['guardian_name','child_name','visit_type','visit_date','visit_time','officer_name'],
  'awaiting_approval',
  true
),
(
  'visit_confirmation',
  'Uthibitisho wa ziara',
  'sw',
  'service',
  1,
  'Uthibitisho wa {{visit_type}} yako Moi Educational Centre tarehe {{visit_date}}',
  E'Habari {{guardian_name}},\n\nTunatarajia kuwakaribisha wewe na {{child_name}} kwa {{visit_type}} tarehe {{visit_date}} saa {{visit_time}}.\n\nTafadhali tujulishe iwapo utahitaji kubadilisha tarehe au saa.\n\nKwa heshima,\n{{officer_name}}\nOfisi ya Udahili, Moi Educational Centre',
  ARRAY['guardian_name','child_name','visit_type','visit_date','visit_time','officer_name'],
  'awaiting_approval',
  true
),
(
  'visit_reminder',
  'Visit reminder (24 hours before)',
  'en',
  'service',
  1,
  'Reminder: Your {{visit_type}} tomorrow at {{visit_time}}',
  E'Dear {{guardian_name}},\n\nThis is a friendly reminder of your {{visit_type}} for {{child_name}} at Moi Educational Centre tomorrow, {{visit_date}}, at {{visit_time}}.\n\nIf anything has come up, please reply or call us so we can reschedule.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
  ARRAY['guardian_name','child_name','visit_type','visit_date','visit_time','officer_name'],
  'awaiting_approval',
  true
),
(
  'visit_reminder',
  'Kikumbusho cha ziara (saa 24 kabla)',
  'sw',
  'service',
  1,
  'Kikumbusho: {{visit_type}} yako kesho saa {{visit_time}}',
  E'Habari {{guardian_name}},\n\nHiki ni kikumbusho cha {{visit_type}} yako kwa ajili ya {{child_name}} katika Moi Educational Centre kesho, {{visit_date}}, saa {{visit_time}}.\n\nIwapo kuna mabadiliko yoyote, tafadhali tujulishe ili tupange siku nyingine.\n\nKwa heshima,\n{{officer_name}}\nOfisi ya Udahili, Moi Educational Centre',
  ARRAY['guardian_name','child_name','visit_type','visit_date','visit_time','officer_name'],
  'awaiting_approval',
  true
),
(
  'missing_documents',
  'Missing documents nudge',
  'en',
  'service',
  1,
  'Documents needed for {{child_name}}''s application ({{reference}})',
  E'Dear {{guardian_name}},\n\nTo continue {{child_name}}''s application for {{grade}} ({{intake}}), we still need the following:\n{{missing_documents}}\n\nYou may reply to this email with clear copies or bring them to the admissions office.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','missing_documents','officer_name'],
  'awaiting_approval',
  true
),
(
  'missing_documents',
  'Nyaraka zinazohitajika',
  'sw',
  'service',
  1,
  'Nyaraka zinazohitajika kwa maombi ya {{child_name}} ({{reference}})',
  E'Habari {{guardian_name}},\n\nIli kuendelea na maombi ya {{child_name}} kwa {{grade}} ({{intake}}), bado tunahitaji nyaraka zifuatazo:\n{{missing_documents}}\n\nUnaweza kutuma nakala safi kwa kujibu barua pepe hii au kuzileta katika ofisi ya udahili.\n\nKwa heshima,\n{{officer_name}}\nOfisi ya Udahili, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','missing_documents','officer_name'],
  'awaiting_approval',
  true
),
(
  'offer_issued',
  'Offer of a place',
  'en',
  'service',
  1,
  'Offer of a place for {{child_name}} at Moi Educational Centre ({{reference}})',
  E'Dear {{guardian_name}},\n\nWe are pleased to offer {{child_name}} a place in {{grade}} for {{intake}}. Your offer letter is attached to this email.\n\nThis offer is held until {{offer_expiry}}. Please contact us if you have any questions about the next steps.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','offer_expiry','officer_name'],
  'awaiting_approval',
  true
),
(
  'offer_issued',
  'Nafasi ya kujiunga',
  'sw',
  'service',
  1,
  'Nafasi ya kujiunga kwa {{child_name}} – Moi Educational Centre ({{reference}})',
  E'Habari {{guardian_name}},\n\nTunafurahi kumpa {{child_name}} nafasi katika {{grade}} kwa {{intake}}. Barua ya nafasi imeambatanishwa na barua pepe hii.\n\nNafasi hii inashikiliwa hadi {{offer_expiry}}. Tafadhali wasiliana nasi ikiwa una swali lolote kuhusu hatua zinazofuata.\n\nKwa heshima,\n{{officer_name}}\nOfisi ya Udahili, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','reference','offer_expiry','officer_name'],
  'awaiting_approval',
  true
)
ON CONFLICT ("slug", "language", "version") DO NOTHING;
