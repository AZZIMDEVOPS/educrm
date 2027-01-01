import {
  date,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { DigestFigures } from "@/server/services/weekly-digest-service";
import { users } from "./auth";

/** One row per Monday. Every recipient of that week gets these saved figures, even on a retry. */
export const digestRuns = pgTable("digest_runs", {
  /** The Monday the digest is sent (YYYY-MM-DD, Africa/Nairobi). */
  weekStart: date("week_start").primaryKey(),
  figuresJson: jsonb("figures_json").$type<DigestFigures>().notNull(),
  calculatedAt: timestamp("calculated_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type DigestDeliveryStatus =
  | "pending"
  | "sending"
  | "sent"
  | "failed" // refused before it was accepted: safe to try again
  | "uncertain" // may have been delivered: never tried again
  | "skipped"; // no longer an active recipient

export const digestDeliveries = pgTable(
  "digest_deliveries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    weekStart: date("week_start")
      .notNull()
      .references(() => digestRuns.weekStart, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").$type<DigestDeliveryStatus>().notNull().default("pending"),
    toEmail: text("to_email"),
    attemptCount: integer("attempt_count").notNull().default(0),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    deliveryMode: text("delivery_mode"),
    externalMessageId: text("external_message_id"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("digest_deliveries_week_user_idx").on(table.weekStart, table.userId)]
);
