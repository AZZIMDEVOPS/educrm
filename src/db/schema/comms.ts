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
import { messageStatusEnum, templateCategoryEnum } from "./enums";
import { users } from "./auth";
import { applications, families, guardians } from "./crm";
import { activities, documents, visits } from "./workflow";

export const templates = pgTable(
  "templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    language: text("language").notNull().default("en"), // "en" | "sw"
    category: templateCategoryEnum("category").notNull().default("service"),
    version: integer("version").notNull().default(1),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    mergeFields: text("merge_fields").array().notNull().default([]),
    /** 'awaiting_approval' | 'approved' | 'archived' */
    approvalStatus: text("approval_status").notNull().default("awaiting_approval"),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("templates_slug_lang_ver_idx").on(table.slug, table.language, table.version),
  ]
);

/**
 * Approval queue for all outbound messages.
 * RULE (COM-01): Nothing sends automatically; a person releases every message.
 */
export const outboundMessages = pgTable(
  "outbound_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    guardianId: uuid("guardian_id")
      .notNull()
      .references(() => guardians.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    toEmail: text("to_email"),
    channel: text("channel").notNull().default("email"), // Phase 1: email only
    language: text("language").notNull().default("en"), // "en" | "sw"
    templateId: uuid("template_id").references(() => templates.id, {
      onDelete: "set null",
    }),
    templateVersion: integer("template_version"),
    category: templateCategoryEnum("category").notNull().default("service"),
    /** 'manual' | 'visit_confirmation' | 'visit_reminder' | 'missing_documents' | 'application_link' | 'offer' | 'sequence' | 'bulk' */
    messageKind: text("message_kind").notNull().default("manual"),
    /** Only a sent reply written or chosen by a person for that family stops the response clock (Item 14). */
    countsAsHumanReply: boolean("counts_as_human_reply").notNull().default(true),
    templateEdited: boolean("template_edited").notNull().default(false),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    /** SHA-256 of exact recipient + subject + body + attachment so release checks exact approved content. */
    contentHash: text("content_hash"),
    status: messageStatusEnum("status").notNull().default("queued"),
    /** 'quiet_hours' | 'planned_time' when status = 'scheduled' */
    scheduledReason: text("scheduled_reason"),
    draftedBy: uuid("drafted_by").references(() => users.id, { onDelete: "set null" }),
    releasedBy: uuid("released_by").references(() => users.id, { onDelete: "set null" }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    scheduledAfter: timestamp("scheduled_after", { withTimezone: true }),
    quietHoursOverrideBy: uuid("quiet_hours_override_by").references(() => users.id, {
      onDelete: "set null",
    }),
    quietHoursOverrideReason: text("quiet_hours_override_reason"),
    visitId: uuid("visit_id").references(() => visits.id, { onDelete: "set null" }),
    visitStartsAtSnapshot: timestamp("visit_starts_at_snapshot", { withTimezone: true }),
    offerExpiresAtSnapshot: timestamp("offer_expires_at_snapshot", { withTimezone: true }),
    missingDocTypeIds: text("missing_doc_type_ids").array(),
    attachmentDocumentId: uuid("attachment_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    attachmentHasDraftFooter: boolean("attachment_has_draft_footer").notNull().default(false),
    isBulk: boolean("is_bulk").notNull().default(false),
    bulkBatchId: uuid("bulk_batch_id"),
    idempotencyKey: text("idempotency_key").unique(),
    sendLockToken: uuid("send_lock_token"),
    sendLockedAt: timestamp("send_locked_at", { withTimezone: true }),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    externalMessageId: text("external_message_id"),
    errorMessage: text("error_message"),
    cancelledBy: uuid("cancelled_by").references(() => users.id, { onDelete: "set null" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    bouncedAt: timestamp("bounced_at", { withTimezone: true }),
    bounceCode: text("bounce_code"),
    bounceReason: text("bounce_reason"),
    inReplyTo: text("in_reply_to"),
    referencesHeader: text("references_header"),
    replyToInboundEmailId: uuid("reply_to_inbound_email_id"),
    sequenceEnrolmentId: uuid("sequence_enrolment_id"),
    sequenceStepOrder: integer("sequence_step_order"),
    sequenceTotalSteps: integer("sequence_total_steps"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("outbound_messages_status_idx").on(table.status),
    index("outbound_messages_family_idx").on(table.familyId),
    index("outbound_messages_owner_status_idx").on(table.ownerId, table.status),
    index("outbound_messages_scheduled_idx").on(table.status, table.scheduledAfter),
    index("outbound_messages_retry_idx").on(table.status, table.nextRetryAt),
    index("outbound_messages_visit_idx").on(table.visitId),
  ]
);

export const guardianStopTokens = pgTable(
  "guardian_stop_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    guardianId: uuid("guardian_id")
      .notNull()
      .references(() => guardians.id, { onDelete: "cascade" }),
    emailNormalised: text("email_normalised").notNull(),
    /** SHA-256 hex hash of the raw opaque token. Raw token is never stored in DB. */
    tokenHash: text("token_hash").notNull().unique(),
    outboundMessageId: uuid("outbound_message_id").references(() => outboundMessages.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [index("guardian_stop_tokens_email_idx").on(table.emailNormalised)]
);

/**
 * Email-address-level permanent opt-out registry (Item 10).
 * Applies across duplicate guardians, other families sharing the email, merges, and new enquiries.
 */
export const emailOptOuts = pgTable("email_opt_outs", {
  emailNormalised: text("email_normalised").primaryKey(),
  guardianId: uuid("guardian_id").references(() => guardians.id, { onDelete: "set null" }),
  familyId: uuid("family_id").references(() => families.id, { onDelete: "set null" }),
  source: text("source").notNull().default("stop_link"), // 'stop_link' | 'staff_recorded'
  optedOutAt: timestamp("opted_out_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Safe local/staging test outbox (Item 1, 8, 16).
 * Visible only to Super Admin and Head of Admissions; pruned after 30 days.
 */
export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    outboundMessageId: uuid("outbound_message_id").references(() => outboundMessages.id, {
      onDelete: "set null",
    }),
    toEmail: text("to_email").notNull(),
    fromEmail: text("from_email").notNull(),
    subject: text("subject").notNull(),
    bodyText: text("body_text").notNull(),
    bodyHtml: text("body_html"),
    attachmentDocumentId: uuid("attachment_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    attachmentFilename: text("attachment_filename"),
    attachmentBytes: integer("attachment_bytes"),
    stopUrl: text("stop_url"),
    rfcMessageId: text("rfc_message_id"),
    inReplyTo: text("in_reply_to"),
    referencesHeader: text("references_header"),
    deliveryMode: text("delivery_mode").notNull().default("outbox"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("email_outbox_created_idx").on(table.createdAt)]
);

export interface SequenceStepDef {
  stepOrder: number; // 1..5
  delayWorkingDays: number; // working days from previous step SENT (or from start for step 1)
  templateSlug: string; // resolved in guardian's preferredLanguage (never silently switched)
}

export const sequences = pgTable("sequences", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").unique(),
  name: text("name").notNull(),
  description: text("description"),
  category: templateCategoryEnum("category").notNull().default("service"),
  validStages: text("valid_stages")
    .array()
    .notNull()
    .default(["new", "contacted", "qualified"]),
  version: integer("version").notNull().default(1),
  /** 'awaiting_approval' | 'approved' */
  approvalStatus: text("approval_status").notNull().default("awaiting_approval"),
  approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  /** Max 5 steps (COM-07) */
  stepsJson: jsonb("steps_json").$type<SequenceStepDef[]>().notNull().default([]),
  stopOnReply: boolean("stop_on_reply").notNull().default(true),
  isActive: boolean("is_active").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sequenceEnrolments = pgTable(
  "sequence_enrolments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sequenceId: uuid("sequence_id")
      .notNull()
      .references(() => sequences.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").references(() => families.id, { onDelete: "cascade" }),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    guardianId: uuid("guardian_id").references(() => guardians.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    sequenceName: text("sequence_name").notNull().default("Follow-up sequence"),
    sequenceVersion: integer("sequence_version").notNull().default(1),
    category: templateCategoryEnum("category").notNull().default("service"),
    validStages: text("valid_stages").array().notNull().default([]),
    /** Immutable snapshot of steps when started (Rule 3). */
    stepsSnapshotJson: jsonb("steps_snapshot_json").$type<SequenceStepDef[]>().notNull().default([]),
    language: text("language").notNull().default("en"),
    /** 1-based index of the current/next step (1..steps.length) */
    currentStep: integer("current_step").notNull().default(1),
    /** 'active' | 'completed' | 'stopped' */
    status: text("status").notNull().default("active"),
    nextStepAt: timestamp("next_step_at", { withTimezone: true }),
    startedBy: uuid("started_by").references(() => users.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    stoppedBy: uuid("stopped_by").references(() => users.id, { onDelete: "set null" }),
    stopReason: text("stop_reason"),
    missingLangWarnedStep: integer("missing_lang_warned_step"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("sequence_enrolments_family_status_idx").on(table.familyId, table.status),
    index("sequence_enrolments_due_idx").on(table.status, table.nextStepAt),
  ]
);

/**
 * Fake inbox for local & staging inbound email simulation (6b-1a).
 * Strictly disabled when APP_ENV=production.
 */
export const testInbox = pgTable(
  "test_inbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    providerMessageId: text("provider_message_id").notNull().unique(),
    rfcMessageId: text("rfc_message_id"),
    inReplyTo: text("in_reply_to"),
    referencesHeader: text("references_header").array().notNull().default([]),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    toEmail: text("to_email"),
    subject: text("subject").notNull(),
    bodyText: text("body_text").notNull(),
    headersJson: jsonb("headers_json").$type<Record<string, string>>().notNull().default({}),
    attachmentsJson: jsonb("attachments_json")
      .$type<
        Array<{
          filename: string;
          mimeType: string;
          contentBase64: string;
          sizeBytes?: number;
        }>
      >()
      .notNull()
      .default([]),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("test_inbox_received_idx").on(table.receivedAt)]
);

/**
 * Imported inbound emails (threaded, new_enquiry, needs_matching, filtered, failed, ignored).
 * provider_message_id UNIQUE guarantees an email is never imported twice.
 */
export const inboundEmails = pgTable(
  "inbound_emails",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    provider: text("provider").notNull().default("fake"),
    providerMessageId: text("provider_message_id").notNull().unique(),
    rfcMessageId: text("rfc_message_id"),
    inReplyTo: text("in_reply_to"),
    referencesHeader: text("references_header").array().notNull().default([]),
    fromEmail: text("from_email").notNull(),
    fromName: text("from_name"),
    toEmail: text("to_email"),
    subject: text("subject").notNull(),
    /** Plain text body; cleared after 30 days for filtered emails (keeping ID, date, reason). */
    bodyText: text("body_text"),
    /** Provider's received timestamp (never the untrusted Date header). */
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    /** 'threaded' | 'new_enquiry' | 'needs_matching' | 'filtered' | 'failed' | 'ignored' */
    status: text("status").notNull(),
    filterReason: text("filter_reason"),
    failureCount: integer("failure_count").notNull().default(0),
    lastError: text("last_error"),
    senderNotOnRecord: boolean("sender_not_on_record").notNull().default(false),
    referenceHint: text("reference_hint"),
    candidateFamilyIds: text("candidate_family_ids").array().notNull().default([]),
    familyId: uuid("family_id").references(() => families.id, { onDelete: "set null" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    activityId: uuid("activity_id").references(() => activities.id, { onDelete: "set null" }),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    needsReply: boolean("needs_reply").notNull().default(false),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    matchedBy: uuid("matched_by").references(() => users.id, { onDelete: "set null" }),
    matchedAt: timestamp("matched_at", { withTimezone: true }),
    redactedBy: uuid("redacted_by").references(() => users.id, { onDelete: "set null" }),
    redactedAt: timestamp("redacted_at", { withTimezone: true }),
    redactedNote: text("redacted_note"),
    contentPurgedAt: timestamp("content_purged_at", { withTimezone: true }),
    stopWordHint: boolean("stop_word_hint").notNull().default(false),
    stopWordTriggered: boolean("stop_word_triggered").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("inbound_emails_status_received_idx").on(table.status, table.receivedAt),
    index("inbound_emails_family_idx").on(table.familyId),
    index("inbound_emails_owner_reply_idx").on(table.ownerId, table.needsReply),
    index("inbound_emails_rfc_id_idx").on(table.rfcMessageId),
  ]
);

export const mailboxSyncState = pgTable("mailbox_sync_state", {
  provider: text("provider").primaryKey(),
  cursor: text("cursor"),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastError: text("last_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Inbound email attachments (6b-1b).
 * Valid PDF/JPG/PNG (<=10MB, max 10/email) encrypted at rest; never auto-filed.
 * Blocked attachments store filename + blockReason only (no file saved).
 */
export const inboundAttachments = pgTable(
  "inbound_attachments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    inboundEmailId: uuid("inbound_email_id")
      .notNull()
      .references(() => inboundEmails.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").references(() => families.id, { onDelete: "set null" }),
    originalFilename: text("original_filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageKey: text("storage_key"),
    sha256: text("sha256"),
    /** 'unfiled' | 'filed' | 'discarded' | 'blocked' | 'deleted' */
    status: text("status").notNull().default("unfiled"),
    blockReason: text("block_reason"),
    virusScanned: boolean("virus_scanned").notNull().default(false),
    noHealthDisciplinaryConfirmed: boolean("no_health_disciplinary_confirmed")
      .notNull()
      .default(false),
    filedDocumentId: uuid("filed_document_id").references(() => documents.id, {
      onDelete: "set null",
    }),
    filedBy: uuid("filed_by").references(() => users.id, { onDelete: "set null" }),
    filedAt: timestamp("filed_at", { withTimezone: true }),
    discardedBy: uuid("discarded_by").references(() => users.id, { onDelete: "set null" }),
    discardedAt: timestamp("discarded_at", { withTimezone: true }),
    warned60dAt: timestamp("warned_60d_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("inbound_attachments_email_idx").on(table.inboundEmailId),
    index("inbound_attachments_family_idx").on(table.familyId),
    index("inbound_attachments_status_created_idx").on(table.status, table.createdAt),
  ]
);

/**
 * Email bounce events matched against real outbound messages (6b-1b).
 */
export const emailBounces = pgTable(
  "email_bounces",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    emailNormalised: text("email_normalised").notNull(),
    outboundMessageId: uuid("outbound_message_id").references(() => outboundMessages.id, {
      onDelete: "set null",
    }),
    inboundEmailId: uuid("inbound_email_id").references(() => inboundEmails.id, {
      onDelete: "set null",
    }),
    familyId: uuid("family_id").references(() => families.id, { onDelete: "set null" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    /** 'hard' | 'soft' | 'sender_policy' */
    bounceType: text("bounce_type").notNull(),
    smtpCode: text("smtp_code"),
    diagnostic: text("diagnostic"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("email_bounces_email_created_idx").on(table.emailNormalised, table.createdAt),
    index("email_bounces_outbound_idx").on(table.outboundMessageId),
  ]
);

/**
 * Hard-bounce email address blocks (6b-1b).
 * Clearable by HoA/Super Admin with reason (logged); correcting guardian email also bypasses old block.
 */
export const emailAddressBlocks = pgTable("email_address_blocks", {
  emailNormalised: text("email_normalised").primaryKey(),
  bounceId: uuid("bounce_id").references(() => emailBounces.id, { onDelete: "set null" }),
  smtpCode: text("smtp_code"),
  reason: text("reason").notNull(),
  blockedAt: timestamp("blocked_at", { withTimezone: true }).notNull().defaultNow(),
  clearedAt: timestamp("cleared_at", { withTimezone: true }),
  clearedBy: uuid("cleared_by").references(() => users.id, { onDelete: "set null" }),
  clearedReason: text("cleared_reason"),
});

/**
 * Super-Admin-configured admissions mailbox connection (6b-4 add-on).
 * Secrets (passwords, client secrets, OAuth tokens) are encrypted at rest with
 * FILE_ENCRYPTION_KEY (AES-256-GCM) and are NEVER returned to the browser, logs,
 * audit entries, or error messages.
 *
 * EMAIL_DELIVERY_MODE remains a server-env-only safety control. Tester emails are kept in
 * system_settings (tester_emails).
 */
export const mailboxConnections = pgTable("mailbox_connections", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** Singleton key ('primary') */
  key: text("key").notNull().unique().default("primary"),
  /** 'none' | 'hostinger' | 'imap_smtp' | 'google_workspace' | 'microsoft_365' */
  provider: text("provider").notNull().default("none"),
  mailboxAddress: text("mailbox_address"),
  imapHost: text("imap_host"),
  imapPort: integer("imap_port"),
  smtpHost: text("smtp_host"),
  smtpPort: integer("smtp_port"),
  passwordEncrypted: text("password_encrypted"),
  googleClientId: text("google_client_id"),
  googleClientSecretEncrypted: text("google_client_secret_encrypted"),
  googleRefreshTokenEncrypted: text("google_refresh_token_encrypted"),
  googleAccessTokenEncrypted: text("google_access_token_encrypted"),
  googleTokenExpiresAt: timestamp("google_token_expires_at", { withTimezone: true }),
  googleConnectedEmail: text("google_connected_email"),
  microsoftTenantId: text("microsoft_tenant_id"),
  microsoftClientId: text("microsoft_client_id"),
  microsoftClientSecretEncrypted: text("microsoft_client_secret_encrypted"),
  lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
  lastTestOk: boolean("last_test_ok"),
  lastTestError: text("last_test_error"),
  updatedById: uuid("updated_by_id").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Bulk email campaigns (Milestone 6c).
 * Head of Admissions and Super Admin only.
 * Individual emails are stored in `outbound_messages` with `is_bulk = true` and `bulk_batch_id`.
 */
export const bulkEmailBatches = pgTable("bulk_email_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  templateKey: text("template_key").notNull(),
  category: templateCategoryEnum("category").notNull().default("service"),
  filtersJson: jsonb("filters_json").notNull().default({}),
  /** 'draft' | 'released' | 'sending' | 'completed' | 'cancelled' */
  status: text("status").notNull().default("draft"),
  recipientCount: integer("recipient_count").notNull().default(0),
  excludedSummaryJson: jsonb("excluded_summary_json").notNull().default({}),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  releasedBy: uuid("released_by").references(() => users.id, { onDelete: "set null" }),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  cancelledBy: uuid("cancelled_by").references(() => users.id, { onDelete: "set null" }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
  cancelReason: text("cancel_reason"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
