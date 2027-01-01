import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  activityDirectionEnum,
  activityTypeEnum,
  applicationStageEnum,
  assessmentRecommendationEnum,
  documentStatusEnum,
  taskStatusEnum,
  taskTypeEnum,
  visitStatusEnum,
  visitTypeEnum,
} from "./enums";
import { users } from "./auth";
import { applications, children, families } from "./crm";
import { documentTypes } from "./settings";

export const stageChanges = pgTable(
  "stage_changes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    fromStage: applicationStageEnum("from_stage"),
    toStage: applicationStageEnum("to_stage").notNull(),
    changedBy: uuid("changed_by").references(() => users.id, { onDelete: "set null" }),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("stage_changes_app_idx").on(table.applicationId)]
);

export const handoverNotes = pgTable(
  "handover_notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    fromOwnerId: uuid("from_owner_id").references(() => users.id, { onDelete: "set null" }),
    toOwnerId: uuid("to_owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    note: text("note").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("handover_notes_family_idx").on(table.familyId)]
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    type: taskTypeEnum("type").notNull().default("call"),
    title: text("title").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    status: taskStatusEnum("status").notNull().default("open"),
    outcome: text("outcome"),
    /** 'manual' | 'offer_expiry_reminder' | 'offer_lapsed' | 'stage_template' | 'waitlist_opened' */
    taskKind: text("task_kind").notNull().default("manual"),
    templateKey: text("template_key"),
    remindedAt: timestamp("reminded_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("tasks_owner_status_due_idx").on(table.ownerId, table.status, table.dueAt),
    index("tasks_app_idx").on(table.applicationId),
  ]
);

export const activities = pgTable(
  "activities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    type: activityTypeEnum("type").notNull(),
    direction: activityDirectionEnum("direction").notNull().default("internal"),
    summary: text("summary").notNull(),
    body: text("body"),
    outcome: text("outcome"),
    externalMessageId: text("external_message_id"),
    metadata: jsonb("metadata"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("activities_family_created_idx").on(table.familyId, table.createdAt)]
);

/** A visiting time staff can book families into, with a limited number of places (VIS-02). */
export const visitSlots = pgTable(
  "visit_slots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    type: visitTypeEnum("type").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    capacity: integer("capacity").notNull(),
    hostId: uuid("host_id").references(() => users.id, { onDelete: "set null" }),
    note: text("note"),
    isOpen: boolean("is_open").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("visit_slots_starts_idx").on(table.startsAt)]
);

export const visits = pgTable(
  "visits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    type: visitTypeEnum("type").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    hostId: uuid("host_id").references(() => users.id, { onDelete: "set null" }),
    /** Null when the visit was booked at a time of its own. */
    slotId: uuid("slot_id").references(() => visitSlots.id, { onDelete: "set null" }),
    status: visitStatusEnum("status").notNull().default("booked"),
    notes: text("notes"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("visits_starts_idx").on(table.startsAt),
    index("visits_slot_idx").on(table.slotId),
  ]
);

export const assessmentResults = pgTable("assessment_results", {
  id: uuid("id").defaultRandom().primaryKey(),
  visitId: uuid("visit_id").references(() => visits.id, { onDelete: "set null" }),
  applicationId: uuid("application_id")
    .notNull()
    .references(() => applications.id, { onDelete: "cascade" }),
  childId: uuid("child_id")
    .notNull()
    .references(() => children.id, { onDelete: "cascade" }),
  areas: jsonb("areas").$type<Record<string, string | number>>().notNull().default({}),
  scoreSummary: text("score_summary"),
  assessorId: uuid("assessor_id").references(() => users.id, { onDelete: "set null" }),
  comments: text("comments"),
  recommendation: assessmentRecommendationEnum("recommendation").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    documentTypeId: uuid("document_type_id")
      .notNull()
      .references(() => documentTypes.id, { onDelete: "restrict" }),
    originalFilename: text("original_filename"),
    mimeType: text("mime_type"),
    sizeBytes: integer("size_bytes"),
    /** Relative path inside UPLOADS_DIR (encrypted with AES-256-GCM) */
    storagePath: text("storage_path"),
    encryptionIv: text("encryption_iv"),
    encryptionAuthTag: text("encryption_auth_tag"),
    status: documentStatusEnum("status").notNull().default("missing"),
    rejectionReason: text("rejection_reason"),
    /** Version history: replacing a document keeps the old encrypted file and row */
    version: integer("version").notNull().default(1),
    isCurrent: boolean("is_current").notNull().default(true),
    replacedByDocumentId: uuid("replaced_by_document_id"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    /** Sent in by the family through their application link (uploadedBy is then empty) */
    uploadedByFamily: boolean("uploaded_by_family").notNull().default(false),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
    verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "set null" }),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("documents_app_idx").on(table.applicationId)]
);

/**
 * The full online application form, one per application (APP-01 to APP-05).
 * Answers are copied to the child and guardian records only when the form is sent.
 * Religion and health answers live only in `sensitiveEncrypted`, never in `answers`;
 * see src/lib/application-form.ts.
 */
export const applicationForms = pgTable(
  "application_forms",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    /** 'not_started' | 'in_progress' | 'submitted' */
    status: text("status").notNull().default("not_started"),
    answers: jsonb("answers").$type<Record<string, string>>().notNull().default({}),
    /** AES-256-GCM JSON of the religion and health answers, kept only while the parent agrees */
    sensitiveEncrypted: text("sensitive_encrypted"),
    /**
     * Set when a visitor began the form on the website: 'new_family', or 'known_family' when it
     * joined a family already on record. Such a form is never filled in from the record.
     */
    websiteStart: text("website_start").$type<"new_family" | "known_family">(),
    /** Staff have given out the current link, so a website visitor may no longer be handed it */
    linkFromStaff: boolean("link_from_staff").notNull().default(false),
    /** SHA-256 of the link's token; both token columns are empty while the link is off */
    tokenHash: text("token_hash"),
    /** AES-256-GCM copy, so staff can give the family the same link again */
    tokenEncrypted: text("token_encrypted"),
    linkExpiresAt: timestamp("link_expires_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    lastSavedAt: timestamp("last_saved_at", { withTimezone: true }),
    /** Empty when the family saved it themselves */
    lastSavedBy: uuid("last_saved_by").references(() => users.id, { onDelete: "set null" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    submittedBy: uuid("submitted_by").references(() => users.id, { onDelete: "set null" }),
    declarationName: text("declaration_name"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("application_forms_application_idx").on(table.applicationId),
    uniqueIndex("application_forms_token_idx").on(table.tokenHash),
  ]
);
