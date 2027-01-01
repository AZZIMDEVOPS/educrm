import {
  pgTable,
  uuid,
  text,
  timestamp,
  jsonb,
  index,
} from "drizzle-orm/pg-core";
import {
  consentActionEnum,
  consentPurposeEnum,
  dataRequestStatusEnum,
  dataRequestTypeEnum,
} from "./enums";
import { users } from "./auth";
import { families, guardians } from "./crm";

/**
 * Append-only consent ledger (DPA-01).
 * Protected by a PostgreSQL trigger blocking UPDATE and DELETE.
 */
export const consents = pgTable(
  "consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    guardianId: uuid("guardian_id")
      .notNull()
      .references(() => guardians.id, { onDelete: "restrict" }),
    purpose: consentPurposeEnum("purpose").notNull(),
    channel: text("channel").notNull(),
    wordingVersion: text("wording_version").notNull(),
    wordingText: text("wording_text").notNull(),
    action: consentActionEnum("action").notNull(),
    capturedBy: uuid("captured_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("consents_guardian_idx").on(table.guardianId)]
);

/**
 * Append-only audit log (AUD-01, AUD-02, DPA-09).
 * Records reads of family records, document views, mutations, exports, logins, permission changes.
 * Protected by a PostgreSQL trigger blocking UPDATE and DELETE.
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    userEmail: text("user_email"),
    userRole: text("user_role"),
    action: text("action").notNull(), // e.g. "family.read", "auth.login", "settings.update"
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    beforeJson: jsonb("before_json"),
    afterJson: jsonb("after_json"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_logs_created_idx").on(table.createdAt),
    index("audit_logs_user_idx").on(table.userId),
    index("audit_logs_entity_idx").on(table.entityType, table.entityId),
    index("audit_logs_action_idx").on(table.action),
  ]
);

/**
 * Data subject request workflow (DPA-05): 7-day statutory SLA.
 */
export const dataRequests = pgTable(
  "data_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    familyId: uuid("family_id").references(() => families.id, { onDelete: "set null" }),
    guardianId: uuid("guardian_id").references(() => guardians.id, { onDelete: "set null" }),
    requesterName: text("requester_name").notNull(),
    requesterContact: text("requester_contact").notNull(),
    type: dataRequestTypeEnum("type").notNull(),
    /** One of RECEIVED_VIA in src/lib/data-requests.ts */
    receivedVia: text("received_via").notNull().default("other"),
    details: text("details"),
    status: dataRequestStatusEnum("status").notNull().default("open"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
    /** Set when someone has checked that the requester is who they say. No data leaves before that. */
    identityCheckedAt: timestamp("identity_checked_at", { withTimezone: true }),
    identityCheckedBy: uuid("identity_checked_by").references(() => users.id, {
      onDelete: "set null",
    }),
    identityNote: text("identity_note"),
    outcome: text("outcome"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    closedBy: uuid("closed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("data_requests_status_due_idx").on(table.status, table.dueAt),
    index("data_requests_family_idx").on(table.familyId),
  ]
);
