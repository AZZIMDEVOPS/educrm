import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { SocialDetected, SocialReason } from "../../lib/social";
import { users } from "./auth";
import { applications, families } from "./crm";
import { activities } from "./workflow";

/**
 * One row per social media page the school runs. Tokens and secrets are encrypted at rest with
 * FILE_ENCRYPTION_KEY and are never returned to the browser, logs or audit entries.
 */
export const socialConnections = pgTable("social_connections", {
  /** 'facebook' | 'instagram' | 'tiktok' | 'youtube' */
  platform: text("platform").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  /** Name the platform itself gave for the page when the connection was tested */
  pageName: text("page_name"),
  accountId: text("account_id"),
  tokenEncrypted: text("token_encrypted"),
  refreshTokenEncrypted: text("refresh_token_encrypted"),
  clientId: text("client_id"),
  clientSecretEncrypted: text("client_secret_encrypted"),
  tokenExpiresAt: timestamp("token_expires_at", { withTimezone: true }),
  /** Set when first switched on. Response clocks never start before this. */
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  /** How far each part (comments, messages, lead forms) has been read, as ISO times */
  readUntil: jsonb("read_until").$type<Record<string, string>>().notNull().default({}),
  lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  lastError: text("last_error"),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Comments, private messages and lead forms from the school's pages, with the evaluation that
 * decided where each one went. (platform, external_id) is unique, so nothing comes in twice.
 */
export const socialItems = pgTable(
  "social_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    platform: text("platform").notNull(),
    /** 'comment' | 'message' | 'lead_form' */
    kind: text("kind").notNull(),
    externalId: text("external_id").notNull(),
    authorExternalId: text("author_external_id"),
    authorName: text("author_name"),
    /** Cleared after 30 days for items that did not become a lead */
    bodyText: text("body_text"),
    permalink: text("permalink"),
    /** Start of the school's post that the comment is on */
    postText: text("post_text"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    score: integer("score").notNull().default(0),
    /** What the evaluation said: 'lead' | 'review' | 'not_lead' */
    decision: text("decision").notNull(),
    reasons: jsonb("reasons").$type<SocialReason[]>().notNull().default([]),
    detected: jsonb("detected").$type<SocialDetected>().notNull().default({}),
    /** Where it is now: 'in_pipeline' | 'needs_review' | 'not_lead' | 'dismissed' */
    status: text("status").notNull(),
    /** Why a person has to look at it */
    reviewNote: text("review_note"),
    candidateFamilyIds: text("candidate_family_ids").array().notNull().default([]),
    familyId: uuid("family_id").references(() => families.id, { onDelete: "set null" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    activityId: uuid("activity_id").references(() => activities.id, { onDelete: "set null" }),
    /** Set when a member of staff typed it in */
    enteredBy: uuid("entered_by").references(() => users.id, { onDelete: "set null" }),
    sortedBy: uuid("sorted_by").references(() => users.id, { onDelete: "set null" }),
    sortedAt: timestamp("sorted_at", { withTimezone: true }),
    repliedBy: uuid("replied_by").references(() => users.id, { onDelete: "set null" }),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    contentPurgedAt: timestamp("content_purged_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("social_items_platform_external_idx").on(table.platform, table.externalId),
    index("social_items_status_occurred_idx").on(table.status, table.occurredAt),
    index("social_items_author_idx").on(table.platform, table.authorExternalId),
    index("social_items_family_idx").on(table.familyId),
  ]
);
