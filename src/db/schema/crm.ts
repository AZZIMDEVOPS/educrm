import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  date,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import {
  applicationStageEnum,
  enquiryChannelEnum,
  familyStatusEnum,
} from "./enums";
import type { FamilyFlags } from "../../lib/family-flags";
import { users } from "./auth";
import { grades, intakes, lostReasons, sections } from "./settings";

export const families = pgTable(
  "families",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    displayName: text("display_name").notNull(), // e.g. "Barasa family"
    primaryGuardianId: uuid("primary_guardian_id"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    status: familyStatusEnum("status").notNull().default("active"),
    flags: jsonb("flags")
      .$type<FamilyFlags>()
      .notNull()
      .default({}),
    tags: text("tags").array().notNull().default([]),
    estate: text("estate"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("families_owner_idx").on(table.ownerId),
    index("families_status_idx").on(table.status),
  ]
);

export const guardians = pgTable(
  "guardians",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    relationship: text("relationship").notNull().default("Parent"), // Mother, Father, Guardian
    /** Normalised E.164 format (+254XXXXXXXXX); nullable for email-first enquiries */
    phonePrimary: text("phone_primary"),
    phoneSecondary: text("phone_secondary"),
    email: text("email"),
    /** e.g. 'contacted_by_email' when an email enquiry initiated contact without a ticked consent box */
    contactBasis: text("contact_basis"),
    contactBasisAt: timestamp("contact_basis_at", { withTimezone: true }),
    estate: text("estate"),
    preferredChannel: text("preferred_channel").default("telephone"),
    preferredTimeNote: text("preferred_time_note"),
    preferredLanguage: text("preferred_language").notNull().default("en"), // "en" | "sw"
    referralCode: text("referral_code").unique(),
    /** One-way stop-all opt-out (DPA-03 / COM-08). Officers cannot clear this. */
    optedOutAll: boolean("opted_out_all").notNull().default(false),
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    /** Set when this guardian was combined into another guardian during a reversible family merge */
    mergedIntoGuardianId: uuid("merged_into_guardian_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("guardians_family_idx").on(table.familyId),
    index("guardians_phone_idx").on(table.phonePrimary),
    index("guardians_email_idx").on(table.email),
  ]
);

/**
 * Child profile.
 * STRICT RULE (FAM-02 / DPA-08): No health or disciplinary columns exist here.
 * Immunisation records are stored strictly as a document type in `documents`.
 */
export const children = pgTable(
  "children",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    dateOfBirth: date("date_of_birth"),
    gender: text("gender"),
    currentSchool: text("current_school"),
    currentGrade: text("current_grade"),
    /** Set when this child was combined into another child during a reversible family merge */
    mergedIntoChildId: uuid("merged_into_child_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("children_family_idx").on(table.familyId)]
);

export const sources = pgTable("sources", {
  id: uuid("id").defaultRandom().primaryKey(),
  channel: enquiryChannelEnum("channel").notNull(),
  name: text("name").notNull(), // e.g. "Website form", "Open day — Nov 2026", "Banner, Ngong Road, Jan 2027"
  campaign: text("campaign"),
  shortCode: text("short_code").unique(),
  eventDate: date("event_date"),
  eventVenue: text("event_venue"),
  eventCapacity: integer("event_capacity"),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const applications = pgTable(
  "applications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Readable reference e.g. MEC-2027-0142 (NOT OnlineSMIS admission number) */
    reference: text("reference").notNull().unique(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    childId: uuid("child_id")
      .notNull()
      .references(() => children.id, { onDelete: "cascade" }),
    sectionId: uuid("section_id").references(() => sections.id, {
      onDelete: "restrict",
    }),
    gradeId: uuid("grade_id").references(() => grades.id, {
      onDelete: "restrict",
    }),
    intakeId: uuid("intake_id").references(() => intakes.id, {
      onDelete: "restrict",
    }),
    stage: applicationStageEnum("stage").notNull().default("new"),
    /** True while a public /enquire draft has not yet been submitted */
    isPartFinished: boolean("is_part_finished").notNull().default(false),
    /** SHA-256 hash of the browser tab's random draft token */
    draftTokenHash: text("draft_token_hash").unique(),
    /** True only if this draft created the family row (so unticking never deletes existing families) */
    draftCreatedFamily: boolean("draft_created_family").notNull().default(false),
    /** Original timestamp when parent ticked "I agree" on /enquire */
    draftConsentAt: timestamp("draft_consent_at", { withTimezone: true }),
    draftConsentVersion: text("draft_consent_version"),
    draftConsentWording: text("draft_consent_wording"),
    draftNewsOptIn: boolean("draft_news_opt_in").notNull().default(false),
    /** Set once admissions consent is written to the immutable consents ledger (on Send or after 30 min idle) */
    draftConsentCommittedAt: timestamp("draft_consent_committed_at", { withTimezone: true }),
    /** Persistent flag when a public enquiry phone matches an existing family (never auto-merged) */
    possibleDuplicateFamilyId: uuid("possible_duplicate_family_id").references(
      () => families.id,
      { onDelete: "set null" }
    ),
    duplicateDismissedAt: timestamp("duplicate_dismissed_at", { withTimezone: true }),
    duplicateDismissedBy: uuid("duplicate_dismissed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Optional section-specific public enquiry details */
    gradeNotSure: boolean("grade_not_sure").notNull().default(false),
    intakeNotSure: boolean("intake_not_sure").notNull().default(false),
    curriculum: text("curriculum"),
    childAgeText: text("child_age_text"),
    pathway: text("pathway"),
    referralCodeRaw: text("referral_code_raw"),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    /** IMMUTABLE first attribution (enforced by PostgreSQL trigger) */
    firstChannel: enquiryChannelEnum("first_channel").notNull(),
    firstSourceId: uuid("first_source_id").references(() => sources.id, {
      onDelete: "set null",
    }),
    firstSourceLabel: text("first_source_label").notNull(),
    referredByGuardianId: uuid("referred_by_guardian_id").references(
      () => guardians.id,
      { onDelete: "set null" }
    ),
    lostReasonId: uuid("lost_reason_id").references(() => lostReasons.id, {
      onDelete: "set null",
    }),
    lostReasonNote: text("lost_reason_note"),
    preExitStage: applicationStageEnum("pre_exit_stage"),
    waitlistPosition: integer("waitlist_position"),
    waitlistedAt: timestamp("waitlisted_at", { withTimezone: true }),
    offerIssuedAt: timestamp("offer_issued_at", { withTimezone: true }),
    offerExpiresAt: timestamp("offer_expires_at", { withTimezone: true }),
    offerLapsedAt: timestamp("offer_lapsed_at", { withTimezone: true }),
    offerExpiryRemindedAt: timestamp("offer_expiry_reminded_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptanceMethod: text("acceptance_method"),
    acceptanceFeePaid: boolean("acceptance_fee_paid").notNull().default(false),
    /** Entered from OnlineSMIS; PREMIUM EDUCATIONAL INSTITUTION CRM never invents one */
    admissionNumber: text("admission_number"),
    firstResponseDueAt: timestamp("first_response_due_at", { withTimezone: true }),
    firstRespondedAt: timestamp("first_responded_at", { withTimezone: true }),
    firstResponseWorkingMins: integer("first_response_working_mins"),
    /** 'measured' | 'not_measured' | 'backfilled_clock' */
    firstResponseStatus: text("first_response_status").notNull().default("measured"),
    firstResponseReopenedAt: timestamp("first_response_reopened_at", { withTimezone: true }),
    firstResponseReopenedReason: text("first_response_reopened_reason"),
    firstResponseOutboundMessageId: uuid("first_response_outbound_message_id"),
    slaWarningAt: timestamp("sla_warning_at", { withTimezone: true }),
    stalledFlaggedAt: timestamp("stalled_flagged_at", { withTimezone: true }),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("applications_family_idx").on(table.familyId),
    index("applications_stage_idx").on(table.stage),
    index("applications_owner_idx").on(table.ownerId),
    index("applications_intake_idx").on(table.intakeId),
    index("applications_part_finished_idx").on(
      table.isPartFinished,
      table.draftConsentCommittedAt,
      table.updatedAt
    ),
  ]
);

export const touches = pgTable(
  "touches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    channel: enquiryChannelEnum("channel").notNull(),
    sourceId: uuid("source_id").references(() => sources.id, { onDelete: "set null" }),
    sourceLabel: text("source_label").notNull(),
    isFirstTouch: boolean("is_first_touch").notNull().default(false),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    utmContent: text("utm_content"),
    utmTerm: text("utm_term"),
    clickId: text("click_id"),
    referrerUrl: text("referrer_url"),
    landingPage: text("landing_page"),
    qrCode: text("qr_code"),
    eventCode: text("event_code"),
    referralCodeRaw: text("referral_code_raw"),
    pagesViewed: jsonb("pages_viewed").$type<string[]>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("touches_application_idx").on(table.applicationId)]
);

export const familyMerges = pgTable("family_merges", {
  id: uuid("id").defaultRandom().primaryKey(),
  survivingFamilyId: uuid("surviving_family_id")
    .notNull()
    .references(() => families.id, { onDelete: "cascade" }),
  mergedFamilyId: uuid("merged_family_id")
    .notNull()
    .references(() => families.id, { onDelete: "cascade" }),
  snapshotJson: jsonb("snapshot_json").notNull(),
  mergedBy: uuid("merged_by")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  mergedAt: timestamp("merged_at", { withTimezone: true }).notNull().defaultNow(),
  reversibleUntil: timestamp("reversible_until", { withTimezone: true }).notNull(),
  reversedAt: timestamp("reversed_at", { withTimezone: true }),
  reversedBy: uuid("reversed_by").references(() => users.id, { onDelete: "set null" }),
});

/**
 * Merge requests proposed by Admissions Officers for Head of Admissions / Super Admin review (FAM-06).
 */
export const mergeRequests = pgTable(
  "merge_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceFamilyId: uuid("source_family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    targetFamilyId: uuid("target_family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    requestedBy: uuid("requested_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    reason: text("reason").notNull(),
    status: text("status").notNull().default("pending"), // "pending" | "approved" | "rejected"
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNote: text("review_note"),
    mergeId: uuid("merge_id").references(() => familyMerges.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("merge_requests_status_idx").on(table.status),
    index("merge_requests_source_idx").on(table.sourceFamilyId),
    index("merge_requests_target_idx").on(table.targetFamilyId),
  ]
);
