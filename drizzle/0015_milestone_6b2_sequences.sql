-- Milestone 6b-2: Follow-up sequences (COM-07)

ALTER TABLE "sequences"
  ADD COLUMN IF NOT EXISTS "slug" text UNIQUE,
  ADD COLUMN IF NOT EXISTS "description" text,
  ADD COLUMN IF NOT EXISTS "category" "template_category" NOT NULL DEFAULT 'service',
  ADD COLUMN IF NOT EXISTS "valid_stages" text[] NOT NULL DEFAULT ARRAY['new','contacted','qualified']::text[],
  ADD COLUMN IF NOT EXISTS "version" integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "approval_status" text NOT NULL DEFAULT 'awaiting_approval',
  ADD COLUMN IF NOT EXISTS "approved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "approved_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone NOT NULL DEFAULT now();

ALTER TABLE "sequence_enrolments"
  ADD COLUMN IF NOT EXISTS "family_id" uuid REFERENCES "families"("id") ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS "guardian_id" uuid REFERENCES "guardians"("id") ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS "owner_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "sequence_name" text NOT NULL DEFAULT 'Follow-up sequence',
  ADD COLUMN IF NOT EXISTS "sequence_version" integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "category" "template_category" NOT NULL DEFAULT 'service',
  ADD COLUMN IF NOT EXISTS "valid_stages" text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN IF NOT EXISTS "steps_snapshot_json" jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS "language" text NOT NULL DEFAULT 'en',
  ADD COLUMN IF NOT EXISTS "started_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "started_at" timestamp with time zone NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS "completed_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "stopped_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "stopped_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "stop_reason" text,
  ADD COLUMN IF NOT EXISTS "missing_lang_warned_step" integer,
  ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone NOT NULL DEFAULT now();

-- Rule 1 & 15: At most one active sequence per child (application)
CREATE UNIQUE INDEX IF NOT EXISTS "sequence_enrolments_one_active_per_app_idx"
  ON "sequence_enrolments" ("application_id")
  WHERE "status" = 'active';

CREATE INDEX IF NOT EXISTS "sequence_enrolments_family_status_idx"
  ON "sequence_enrolments" ("family_id", "status");

CREATE INDEX IF NOT EXISTS "sequence_enrolments_due_idx"
  ON "sequence_enrolments" ("status", "next_step_at");

ALTER TABLE "outbound_messages"
  ADD COLUMN IF NOT EXISTS "sequence_enrolment_id" uuid REFERENCES "sequence_enrolments"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "sequence_step_order" integer,
  ADD COLUMN IF NOT EXISTS "sequence_total_steps" integer;

-- Rule 5 & 20: Prevent duplicate drafts for the same enrolment step even when two jobs run at once
CREATE UNIQUE INDEX IF NOT EXISTS "outbound_messages_seq_step_unique_idx"
  ON "outbound_messages" ("sequence_enrolment_id", "sequence_step_order")
  WHERE "sequence_enrolment_id" IS NOT NULL;

-- Rule 17: Seed starter sequence templates (EN & SW, service, awaiting school approval)
INSERT INTO "templates" ("slug", "name", "language", "category", "version", "subject", "body", "merge_fields", "approval_status", "is_active")
VALUES
  (
    'seq_new_enquiry_1',
    'New enquiry follow-up — Step 1',
    'en',
    'service',
    1,
    'Following up on {{child_name}}''s enquiry at Moi Educational Centre',
    'Dear {{guardian_name}},

Thank you for getting in touch with Moi Educational Centre about {{child_name}} ({{grade_name}}).

We wanted to check whether you have any questions about admissions, fees or visiting the school. Reply to this email or call our admissions office and we will be glad to help.

Warm regards,
{{officer_name}}
Admissions Office, Moi Educational Centre',
    ARRAY['guardian_name','child_name','grade_name','officer_name']::text[],
    'awaiting_approval',
    true
  ),
  (
    'seq_new_enquiry_1',
    'Ufuatiliaji wa swali jipya — Hatua ya 1',
    'sw',
    'service',
    1,
    'Ufuatiliaji wa maombi ya {{child_name}} katika Moi Educational Centre',
    'Mpendwa {{guardian_name}},

Asante kwa kuwasiliana na Moi Educational Centre kuhusu {{child_name}} ({{grade_name}}).

Tungependa kujua kama una maswali yoyote kuhusu udahili, ada au kutembelea shule. Jibu barua pepe hii au piga simu katika ofisi yetu ya udahili na tutafurahi kukusaidia.

Kwa heshima,
{{officer_name}}
Ofisi ya Udahili, Moi Educational Centre',
    ARRAY['guardian_name','child_name','grade_name','officer_name']::text[],
    'awaiting_approval',
    true
  ),
  (
    'seq_new_enquiry_2',
    'New enquiry follow-up — Step 2',
    'en',
    'service',
    1,
    'Would you like to visit Moi Educational Centre for {{child_name}}?',
    'Dear {{guardian_name}},

We are still holding your enquiry for {{child_name}} ({{grade_name}}, {{intake_name}}) and would love to show you around the school.

If you would like to book a visit or ask anything before deciding, simply reply to this email with a day that suits you.

Warm regards,
{{officer_name}}
Admissions Office, Moi Educational Centre',
    ARRAY['guardian_name','child_name','grade_name','intake_name','officer_name']::text[],
    'awaiting_approval',
    true
  ),
  (
    'seq_new_enquiry_2',
    'Ufuatiliaji wa swali jipya — Hatua ya 2',
    'sw',
    'service',
    1,
    'Je, ungependa kutembelea Moi Educational Centre kwa ajili ya {{child_name}}?',
    'Mpendwa {{guardian_name}},

Bado tunashikilia swali lako kuhusu {{child_name}} ({{grade_name}}, {{intake_name}}) na tungependa kukukaribisha kutembelea shule.

Kama ungependa kupanga ziara au kuuliza jambo lolote kabla ya kuamua, jibu tu barua pepe hii ukitaja siku inayokufaa.

Kwa heshima,
{{officer_name}}
Ofisi ya Udahili, Moi Educational Centre',
    ARRAY['guardian_name','child_name','grade_name','intake_name','officer_name']::text[],
    'awaiting_approval',
    true
  ),
  (
    'seq_new_enquiry_3',
    'New enquiry follow-up — Step 3',
    'en',
    'service',
    1,
    'Checking in about {{child_name}}''s place for {{intake_name}}',
    'Dear {{guardian_name}},

We are checking in one last time regarding {{child_name}}''s enquiry for {{grade_name}} ({{intake_name}}).

If you are still considering Moi Educational Centre, please reply whenever you are ready and we will guide you through the next step. If your plans have changed, just let us know so we can update our records.

Warm regards,
{{officer_name}}
Admissions Office, Moi Educational Centre',
    ARRAY['guardian_name','child_name','grade_name','intake_name','officer_name']::text[],
    'awaiting_approval',
    true
  ),
  (
    'seq_new_enquiry_3',
    'Ufuatiliaji wa swali jipya — Hatua ya 3',
    'sw',
    'service',
    1,
    'Kukujulia hali kuhusu nafasi ya {{child_name}} kwa {{intake_name}}',
    'Mpendwa {{guardian_name}},

Tunakujulia hali kwa mara ya mwisho kuhusu swali la {{child_name}} kwa {{grade_name}} ({{intake_name}}).

Kama bado unafikiria Moi Educational Centre, tafadhali jibu wakati wowote ukiwa tayari na tutakuongoza hatua inayofuata. Kama mipango yako imebadilika, tufahamishe ili tusasishe kumbukumbu zetu.

Kwa heshima,
{{officer_name}}
Ofisi ya Udahili, Moi Educational Centre',
    ARRAY['guardian_name','child_name','grade_name','intake_name','officer_name']::text[],
    'awaiting_approval',
    true
  )
ON CONFLICT DO NOTHING;

-- Rule 17: Seed starter sequence "New enquiry follow-up" (switched OFF, awaiting school approval, working days 2, 5, 10 total = delays 2, 3, 5)
INSERT INTO "sequences" ("slug", "name", "description", "category", "valid_stages", "version", "approval_status", "is_active", "stop_on_reply", "steps_json")
VALUES (
  'new_enquiry_follow_up',
  'New enquiry follow-up',
  'Three gentle check-ins for new enquiries (working days 2, 5 and 10 from start).',
  'service',
  ARRAY['new','contacted','qualified']::text[],
  1,
  'awaiting_approval',
  false,
  true,
  '[
    {"stepOrder": 1, "delayWorkingDays": 2, "templateSlug": "seq_new_enquiry_1"},
    {"stepOrder": 2, "delayWorkingDays": 3, "templateSlug": "seq_new_enquiry_2"},
    {"stepOrder": 3, "delayWorkingDays": 5, "templateSlug": "seq_new_enquiry_3"}
  ]'::jsonb
)
ON CONFLICT ("slug") DO NOTHING;
