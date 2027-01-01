-- Milestone 6a review cleanup:
-- 1. Archive duplicate `document_reminder` templates while preserving sent message history (Item 13)
-- 2. Standardise `visit_confirmation` (en) and `offer_reminder` (en) wording with greeting, child name, valid merge fields, and signature (Item 12)
-- 3. Add `offer_reminder` in Kiswahili (sw) (Item 13)
-- 4. Keep all active starter templates in `awaiting_approval` until the school approves them
-- 5. Downgrade existing generated draft offer letters from `verified` to `pending` (Item 9)

UPDATE "templates"
SET "is_active" = false,
    "approval_status" = 'archived'
WHERE "slug" = 'document_reminder';
--> statement-breakpoint

UPDATE "templates"
SET "name" = 'Visit confirmation',
    "subject" = 'Your {{visit_type}} at Moi Educational Centre on {{visit_date}}',
    "body" = E'Dear {{guardian_name}},\n\nWe look forward to welcoming you and {{child_name}} for your {{visit_type}} on {{visit_date}} at {{visit_time}}.\n\nPlease let us know if you need to change the date or time.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
    "merge_fields" = ARRAY['guardian_name','child_name','visit_type','visit_date','visit_time','officer_name'],
    "approval_status" = 'awaiting_approval',
    "approved_by" = NULL,
    "approved_at" = NULL
WHERE "slug" = 'visit_confirmation' AND "language" = 'en' AND "is_active" = true;
--> statement-breakpoint

UPDATE "templates"
SET "name" = 'Offer reminder',
    "subject" = 'Reminder: Offer of a place for {{child_name}} (expires {{offer_expiry}})',
    "body" = E'Dear {{guardian_name}},\n\nThis is a friendly reminder that {{child_name}}''s offer of a place in {{grade}} ({{intake}}) at Moi Educational Centre is held until {{offer_expiry}}.\n\nPlease let us know if you are ready to confirm or if you have any questions.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
    "merge_fields" = ARRAY['guardian_name','child_name','grade','intake','offer_expiry','officer_name'],
    "approval_status" = 'awaiting_approval',
    "approved_by" = NULL,
    "approved_at" = NULL
WHERE "slug" = 'offer_reminder' AND "language" = 'en' AND "is_active" = true;
--> statement-breakpoint

INSERT INTO "templates" ("slug", "name", "language", "category", "version", "subject", "body", "merge_fields", "approval_status", "is_active")
VALUES (
  'offer_reminder',
  'Offer reminder',
  'en',
  'service',
  1,
  'Reminder: Offer of a place for {{child_name}} (expires {{offer_expiry}})',
  E'Dear {{guardian_name}},\n\nThis is a friendly reminder that {{child_name}}''s offer of a place in {{grade}} ({{intake}}) at Moi Educational Centre is held until {{offer_expiry}}.\n\nPlease let us know if you are ready to confirm or if you have any questions.\n\nWarm regards,\n{{officer_name}}\nAdmissions Office, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','offer_expiry','officer_name'],
  'awaiting_approval',
  true
)
ON CONFLICT ("slug", "language", "version") DO NOTHING;
--> statement-breakpoint

INSERT INTO "templates" ("slug", "name", "language", "category", "version", "subject", "body", "merge_fields", "approval_status", "is_active")
VALUES (
  'offer_reminder',
  'Kikumbusho cha nafasi ya kujiunga',
  'sw',
  'service',
  1,
  'Kikumbusho: Nafasi ya {{child_name}} (mwisho {{offer_expiry}})',
  E'Habari {{guardian_name}},\n\nHiki ni kikumbusho kuwa nafasi ya {{child_name}} kujiunga na Moi Educational Centre katika {{grade}} ({{intake}}) inashikiliwa hadi tarehe {{offer_expiry}}.\n\nTafadhali tujulishe iwapo uko tayari kuthibitisha au una swali lolote.\n\nKwa heshima,\n{{officer_name}}\nOfisi ya Udahili, Moi Educational Centre',
  ARRAY['guardian_name','child_name','grade','intake','offer_expiry','officer_name'],
  'awaiting_approval',
  true
)
ON CONFLICT ("slug", "language", "version") DO NOTHING;
--> statement-breakpoint

UPDATE "templates"
SET "approval_status" = 'awaiting_approval',
    "approved_by" = NULL,
    "approved_at" = NULL
WHERE "is_active" = true;
--> statement-breakpoint

UPDATE "documents" d
SET "status" = 'pending',
    "verified_by" = NULL,
    "verified_at" = NULL,
    "updated_at" = NOW()
FROM "document_types" dt
WHERE d."document_type_id" = dt."id"
  AND dt."slug" = 'offer_letter'
  AND d."original_filename" LIKE 'MEC-Offer-Letter-%'
  AND d."status" = 'verified';
