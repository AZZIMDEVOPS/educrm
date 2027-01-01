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
import { users } from "./auth";
import { applications, families } from "./crm";
import { grades, intakes, sections } from "./settings";
import { socialItems } from "./social";

export const smLeads = pgTable(
  "sm_leads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    leadCode: text("lead_code").notNull(),
    socialItemId: uuid("social_item_id").references(() => socialItems.id, {
      onDelete: "set null",
    }),
    platform: text("platform").notNull(),
    campaignOrAccount: text("campaign_or_account").notNull().default(""),
    externalId: text("external_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    fullName: text("full_name").notNull(),
    phone: text("phone"),
    phoneNormalised: text("phone_normalised"),
    email: text("email"),
    interestedClass: text("interested_class"),
    gradeId: uuid("grade_id").references(() => grades.id, { onDelete: "set null" }),
    intakeId: uuid("intake_id").references(() => intakes.id, { onDelete: "set null" }),
    enquiryMessage: text("enquiry_message").notNull().default(""),
    sourceUrl: text("source_url"),
    status: text("status").notNull().default("New"),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewNotes: text("review_notes").notNull().default(""),
    duplicateOfLeadId: uuid("duplicate_of_lead_id"),
    duplicateFamilyId: uuid("duplicate_family_id").references(() => families.id, {
      onDelete: "set null",
    }),
    transferredDestination: text("transferred_destination"),
    transferredFamilyId: uuid("transferred_family_id").references(() => families.id, {
      onDelete: "set null",
    }),
    transferredApplicationId: uuid("transferred_application_id").references(
      () => applications.id,
      { onDelete: "set null" }
    ),
    transferredBy: uuid("transferred_by").references(() => users.id, {
      onDelete: "set null",
    }),
    transferredAt: timestamp("transferred_at", { withTimezone: true }),
    rawPayload: jsonb("raw_payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("sm_leads_code_idx").on(table.leadCode),
    index("sm_leads_status_received_idx").on(table.status, table.receivedAt),
    index("sm_leads_phone_idx").on(table.phoneNormalised),
  ]
);

export const websiteLeads = pgTable(
  "website_leads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    submissionCode: text("submission_code").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    originForm: text("origin_form").notNull(),
    sourceUrl: text("source_url"),
    submissionType: text("submission_type").notNull(),
    applicantName: text("applicant_name").notNull(),
    childName: text("child_name"),
    email: text("email"),
    phone: text("phone"),
    phoneNormalised: text("phone_normalised"),
    interestedClassOrPosition: text("interested_class_or_position"),
    preferredVisitDate: text("preferred_visit_date"),
    message: text("message").notNull().default(""),
    assignedDepartment: text("assigned_department").notNull().default("Admissions"),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("Received"),
    processingStatus: text("processing_status").notNull().default("pending"),
    processingError: text("processing_error"),
    destinationModule: text("destination_module"),
    destinationRecordId: text("destination_record_id"),
    destinationFamilyId: uuid("destination_family_id").references(() => families.id, {
      onDelete: "set null",
    }),
    destinationApplicationId: uuid("destination_application_id").references(
      () => applications.id,
      { onDelete: "set null" }
    ),
    duplicateOfId: uuid("duplicate_of_id"),
    rawPayload: jsonb("raw_payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("website_leads_code_idx").on(table.submissionCode),
    index("website_leads_type_received_idx").on(table.submissionType, table.receivedAt),
    index("website_leads_dept_status_idx").on(table.assignedDepartment, table.status),
  ]
);

export const leadTransferHistory = pgTable(
  "lead_transfer_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    leadSource: text("lead_source").notNull(),
    leadId: uuid("lead_id").notNull(),
    destination: text("destination").notNull(),
    destinationRecordId: text("destination_record_id"),
    destinationReference: text("destination_reference"),
    status: text("status").notNull().default("succeeded"),
    errorMessage: text("error_message"),
    performedBy: uuid("performed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    performedByName: text("performed_by_name").notNull().default("System"),
    notes: text("notes").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("lead_transfer_history_lead_idx").on(
      table.leadSource,
      table.leadId,
      table.createdAt
    ),
  ]
);

export const hrCandidates = pgTable(
  "hr_candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    candidateCode: text("candidate_code").notNull(),
    fullName: text("full_name").notNull(),
    email: text("email"),
    phone: text("phone"),
    phoneNormalised: text("phone_normalised"),
    highestQualification: text("highest_qualification").notNull().default(""),
    specialisation: text("specialisation").notNull().default(""),
    departmentInterest: text("department_interest").notNull().default(""),
    yearsExperience: text("years_experience").notNull().default(""),
    tscNumber: text("tsc_number"),
    summary: text("summary").notNull().default(""),
    inTalentPool: boolean("in_talent_pool").notNull().default(false),
    source: text("source").notNull().default("Website"),
    sourceWebsiteLeadId: uuid("source_website_lead_id").references(() => websiteLeads.id, {
      onDelete: "set null",
    }),
    internalNotes: text("internal_notes").notNull().default(""),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("hr_candidates_code_idx").on(table.candidateCode),
    index("hr_candidates_phone_idx").on(table.phoneNormalised),
    index("hr_candidates_talent_pool_idx").on(table.inTalentPool, table.createdAt),
  ]
);

export const hrJobApplications = pgTable(
  "hr_job_applications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicationCode: text("application_code").notNull(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => hrCandidates.id, { onDelete: "cascade" }),
    jobPosition: text("job_position").notNull(),
    department: text("department").notNull().default("Academic"),
    status: text("status").notNull().default("New Application"),
    assignedTo: uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
    internalNotes: text("internal_notes").notNull().default(""),
    sourceWebsiteLeadId: uuid("source_website_lead_id").references(() => websiteLeads.id, {
      onDelete: "set null",
    }),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("hr_job_applications_code_idx").on(table.applicationCode),
    index("hr_job_applications_status_idx").on(table.status, table.appliedAt),
  ]
);

export const hrCandidateDocuments = pgTable(
  "hr_candidate_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => hrCandidates.id, { onDelete: "cascade" }),
    jobApplicationId: uuid("job_application_id").references(() => hrJobApplications.id, {
      onDelete: "set null",
    }),
    docType: text("doc_type").notNull().default("cv"),
    originalFilename: text("original_filename").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storagePath: text("storage_path").notNull(),
    encryptionIv: text("encryption_iv").notNull(),
    encryptionAuthTag: text("encryption_auth_tag").notNull(),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("hr_candidate_docs_candidate_idx").on(table.candidateId, table.createdAt),
  ]
);

export const channelLeads = pgTable(
  "channel_leads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    leadCode: text("lead_code").notNull(),
    channelType: text("channel_type").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
    parentName: text("parent_name").notNull(),
    phone: text("phone").notNull(),
    phoneNormalised: text("phone_normalised"),
    email: text("email"),
    childName: text("child_name"),
    sectionId: uuid("section_id").references(() => sections.id, { onDelete: "set null" }),
    sectionName: text("section_name"),
    gradeId: uuid("grade_id").references(() => grades.id, { onDelete: "set null" }),
    gradeName: text("grade_name"),
    intakeId: uuid("intake_id").references(() => intakes.id, { onDelete: "set null" }),
    intakeName: text("intake_name"),
    sourceDetail: text("source_detail").notNull().default(""),
    handledByName: text("handled_by_name"),
    notes: text("notes").notNull().default(""),
    status: text("status").notNull().default("Pushed to Inquiries"),
    syncError: text("sync_error"),
    familyId: uuid("family_id").references(() => families.id, { onDelete: "set null" }),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    applicationReference: text("application_reference"),
    duplicateFamilyId: uuid("duplicate_family_id").references(() => families.id, {
      onDelete: "set null",
    }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("channel_leads_code_idx").on(table.leadCode),
    index("channel_leads_type_captured_idx").on(table.channelType, table.capturedAt),
    index("channel_leads_phone_idx").on(table.phoneNormalised),
  ]
);

export const interviewEntries = pgTable(
  "interview_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    interviewDate: text("interview_date").notNull(), // YYYY-MM-DD
    learnerName: text("learner_name").notNull(),
    parentName: text("parent_name").notNull().default(""),
    parentPhone: text("parent_phone"),
    section: text("section").notNull(),
    grade: text("grade").notNull(),
    termLabel: text("term_label").notNull(),
    outcome: text("outcome").notNull().default("Completed"),
    remarks: text("remarks").notNull().default(""),
    recordedBy: uuid("recorded_by").references(() => users.id, { onDelete: "set null" }),
    recordedByName: text("recorded_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("interview_entries_date_idx").on(table.interviewDate),
    index("interview_entries_term_idx").on(table.termLabel, table.interviewDate),
    index("interview_entries_section_idx").on(table.section, table.grade),
  ]
);
