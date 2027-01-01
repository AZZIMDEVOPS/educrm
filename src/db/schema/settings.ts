import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  date,
  timestamp,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { applicationStageEnum, enquiryChannelEnum } from "./enums";
import { users } from "./auth";

export const sections = pgTable("sections", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(), // pre-school, primary, junior, senior
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const grades = pgTable("grades", {
  id: uuid("id").defaultRandom().primaryKey(),
  sectionId: uuid("section_id")
    .notNull()
    .references(() => sections.id, { onDelete: "restrict" }),
  name: text("name").notNull(), // PP1, PP2, Grade 1..12
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const intakes = pgTable(
  "intakes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(), // e.g. "Term 1, 2027" or "Cambridge Term 2, 2026-2027"
    curriculum: text("curriculum").notNull().default("cbc"), // "cbc" | "cambridge"
    year: integer("year").notNull(),
    term: integer("term").notNull(), // 1, 2, 3
    isDefault: boolean("is_default").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    startsOn: date("starts_on"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("intakes_curriculum_year_term_idx").on(
      table.curriculum,
      table.year,
      table.term
    ),
  ]
);

export const capacities = pgTable(
  "capacities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    intakeId: uuid("intake_id")
      .notNull()
      .references(() => intakes.id, { onDelete: "cascade" }),
    gradeId: uuid("grade_id")
      .notNull()
      .references(() => grades.id, { onDelete: "cascade" }),
    places: integer("places").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    enrolled: integer("enrolled").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("capacities_intake_grade_idx").on(table.intakeId, table.gradeId)]
);

export const lostReasons = pgTable("lost_reasons", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(),
  label: text("label").notNull(),
  requiresNote: boolean("requires_note").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const documentTypes = pgTable("document_types", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: text("slug").notNull().unique(), // birth_certificate, report_forms, immunisation_record, passport_photo
  name: text("name").notNull(),
  requiredBeforeStage: applicationStageEnum("required_before_stage"),
  exemptSectionSlugs: text("exempt_section_slugs").array().notNull().default([]),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const channelSlaTargets = pgTable("channel_sla_targets", {
  id: uuid("id").defaultRandom().primaryKey(),
  channel: enquiryChannelEnum("channel").notNull().unique(),
  targetWorkingMinutes: integer("target_working_minutes").notNull(),
  warningThresholdPercent: integer("warning_threshold_percent").notNull().default(75), // last quarter = 75% elapsed
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const workingHours = pgTable("working_hours", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** 0 = Sunday, 1 = Monday ... 6 = Saturday */
  dayOfWeek: integer("day_of_week").notNull().unique(),
  isOpen: boolean("is_open").notNull().default(false),
  openTime: text("open_time"), // "08:00"
  closeTime: text("close_time"), // "17:00"
});

export const publicHolidays = pgTable("public_holidays", {
  id: uuid("id").defaultRandom().primaryKey(),
  holidayDate: date("holiday_date").notNull().unique(),
  name: text("name").notNull(),
});

export const stageTaskTemplates = pgTable("stage_task_templates", {
  id: uuid("id").defaultRandom().primaryKey(),
  stage: applicationStageEnum("stage").notNull(),
  taskType: text("task_type").notNull().default("call"), // call | email | meeting | other
  titleTemplate: text("title_template").notNull(), // supports {{child}}
  dueWorkingDays: integer("due_working_days").notNull().default(1),
  isActive: boolean("is_active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const inAppAlerts = pgTable("in_app_alerts", {
  id: uuid("id").defaultRandom().primaryKey(),
  recipientRole: text("recipient_role").notNull(), // e.g. 'head_of_admissions'
  recipientUserId: uuid("recipient_user_id").references(() => users.id, { onDelete: "cascade" }),
  applicationId: uuid("application_id"),
  familyId: uuid("family_id"),
  kind: text("kind").notNull(), // 'sla_warning' | 'stalled' | 'task_reminder'
  message: text("message").notNull(),
  dedupeKey: text("dedupe_key").notNull().unique(),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  acknowledgedBy: uuid("acknowledged_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const systemSettings = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  description: text("description"),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const subProcessors = pgTable("sub_processors", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  purpose: text("purpose").notNull(),
  hostingRegion: text("hosting_region").notNull(),
  dpaSigned: boolean("dpa_signed").notNull().default(false),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const savedViews = pgTable("saved_views", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  screen: text("screen").notNull(), // "families" | "pipeline"
  filtersJson: jsonb("filters_json").notNull(),
  columnsJson: jsonb("columns_json"),
  isShared: boolean("is_shared").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
