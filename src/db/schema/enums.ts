import { pgEnum } from "drizzle-orm/pg-core";

export const userRoleEnum = pgEnum("user_role", [
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
  "marketing",
  "leadership",
  "front_office",
  "hr_officer",
]);

export const userStatusEnum = pgEnum("user_status", [
  "active",
  "invited",
  "deactivated",
]);

export const familyStatusEnum = pgEnum("family_status", [
  "active",
  "merged",
  "anonymised",
]);

export const enquiryChannelEnum = pgEnum("enquiry_channel", [
  "website",
  "email",
  "telephone",
  "walk_in",
  "open_day",
  "qr_code",
  "referral",
  "social_media",
  "other_manual",
]);

export const applicationStageEnum = pgEnum("application_stage", [
  "new",
  "contacted",
  "qualified",
  "application_started",
  "application_complete",
  "interview_or_assessment",
  "offer_issued",
  "accepted",
  "enrolled",
  "waitlisted",
  "lost",
  "closed_duplicate",
]);

export const taskTypeEnum = pgEnum("task_type", [
  "call",
  "email",
  "meeting",
  "other",
]);

export const taskStatusEnum = pgEnum("task_status", [
  "open",
  "completed",
  "cancelled",
]);

export const activityTypeEnum = pgEnum("activity_type", [
  "email",
  "call",
  "visit",
  "note",
  "hand_logged_message",
  "document",
  "stage_change",
  "handover",
  "system",
]);

export const activityDirectionEnum = pgEnum("activity_direction", [
  "inbound",
  "outbound",
  "internal",
]);

export const visitTypeEnum = pgEnum("visit_type", [
  "tour",
  "meeting",
  "assessment",
]);

export const visitStatusEnum = pgEnum("visit_status", [
  "booked",
  "attended",
  "no_show",
  "rescheduled",
  "cancelled",
]);

export const assessmentRecommendationEnum = pgEnum("assessment_recommendation", [
  "admit",
  "admit_with_support",
  "not_admitted",
]);

export const documentStatusEnum = pgEnum("document_status", [
  "missing",
  "pending",
  "verified",
  "rejected",
]);

export const templateCategoryEnum = pgEnum("template_category", [
  "service",
  "marketing",
]);

export const messageStatusEnum = pgEnum("message_status", [
  "draft",
  "queued",
  "held_quiet_hours",
  "scheduled",
  "released",
  "sending",
  "sent",
  "failed",
  "uncertain",
  "cancelled",
  "bounced",
]);

export const consentPurposeEnum = pgEnum("consent_purpose", [
  "admissions_service",
  "marketing",
  "tracking_cookies",
  "child_religion_health",
]);

export const consentActionEnum = pgEnum("consent_action", [
  "given",
  "withdrawn",
]);

export const dataRequestTypeEnum = pgEnum("data_request_type", [
  "access",
  "correction",
  "deletion",
  "objection",
  "portability",
]);

export const dataRequestStatusEnum = pgEnum("data_request_status", [
  "open",
  "in_progress",
  "completed",
  "rejected",
]);
