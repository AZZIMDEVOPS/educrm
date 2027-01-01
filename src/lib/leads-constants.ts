/** Client-safe types and constants for SM Leads, Website Leads, and HR Recruitment. */

export const SM_PLATFORMS = [
  "facebook",
  "instagram",
  "tiktok",
  "linkedin",
  "youtube",
  "whatsapp",
  "other",
] as const;
export type SmPlatform = (typeof SM_PLATFORMS)[number];

export const SM_PLATFORM_LABELS: Record<SmPlatform, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  whatsapp: "WhatsApp",
  other: "Other Social",
};

export const SM_LEAD_STATUSES = [
  "New",
  "Under Review",
  "Qualified",
  "Transferred",
  "Rejected",
  "Duplicate",
] as const;
export type SmLeadStatus = (typeof SM_LEAD_STATUSES)[number];

export const WEBSITE_SUBMISSION_TYPES = [
  "student_application",
  "general_enquiry",
  "contact_form",
  "school_visit",
  "staff_application",
  "talent_pool",
  "other_enquiry",
] as const;
export type WebsiteSubmissionType = (typeof WEBSITE_SUBMISSION_TYPES)[number];

export const WEBSITE_SUBMISSION_TYPE_LABELS: Record<WebsiteSubmissionType, string> = {
  student_application: "Student Admission Application",
  general_enquiry: "General Enquiry",
  contact_form: "Contact Form",
  school_visit: "School Visit Request",
  staff_application: "Staff Job Application",
  talent_pool: "Talent Pool Submission",
  other_enquiry: "Other Website Enquiry",
};

export const HR_WEBSITE_SUBMISSION_TYPES: ReadonlySet<WebsiteSubmissionType> = new Set([
  "staff_application",
  "talent_pool",
]);

export const ADMISSIONS_WEBSITE_SUBMISSION_TYPES: ReadonlySet<WebsiteSubmissionType> = new Set([
  "student_application",
  "general_enquiry",
  "contact_form",
  "school_visit",
  "other_enquiry",
]);

export const WEBSITE_LEAD_STATUSES = [
  "Received",
  "Processing",
  "Synced",
  "Pending Retry",
  "Duplicate",
  "Archived",
] as const;
export type WebsiteLeadStatus = (typeof WEBSITE_LEAD_STATUSES)[number];

export const HR_APPLICATION_STATUSES = [
  "New Application",
  "Under Review",
  "Shortlisted",
  "Interview Stage",
  "Selected",
  "Unsuccessful",
  "Withdrawn",
] as const;
export type HrApplicationStatus = (typeof HR_APPLICATION_STATUSES)[number];

export const HR_DOC_TYPES = [
  "cv",
  "cover_letter",
  "certificate",
  "tsc_certificate",
  "other",
] as const;
export type HrDocType = (typeof HR_DOC_TYPES)[number];

export const HR_DOC_TYPE_LABELS: Record<HrDocType, string> = {
  cv: "CV / Resume",
  cover_letter: "Cover Letter",
  certificate: "Academic Certificate",
  tsc_certificate: "TSC Certificate",
  other: "Supporting Document",
};

export interface TransferHistoryEntry {
  id: string;
  leadSource: string;
  leadId: string;
  destination: string;
  destinationRecordId: string | null;
  destinationReference: string | null;
  status: string;
  errorMessage: string | null;
  performedByName: string;
  notes: string;
  createdAt: string;
}

export interface SmLeadView {
  id: string;
  leadCode: string;
  platform: SmPlatform;
  campaignOrAccount: string;
  receivedAt: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  interestedClass: string | null;
  gradeId: string | null;
  intakeId: string | null;
  enquiryMessage: string;
  sourceUrl: string | null;
  status: SmLeadStatus;
  assignedTo: string | null;
  assignedToName: string | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNotes: string;
  duplicateOfLeadId: string | null;
  duplicateFamilyId: string | null;
  transferredDestination: "inquiries" | "applications" | null;
  transferredFamilyId: string | null;
  transferredApplicationId: string | null;
  transferredByName: string | null;
  transferredAt: string | null;
  history: TransferHistoryEntry[];
}

export interface SmLeadsSummary {
  total: number;
  newLeads: number;
  unreviewed: number;
  qualified: number;
  transferred: number;
  duplicates: number;
}

export interface WebsiteLeadView {
  id: string;
  submissionCode: string;
  receivedAt: string;
  originForm: string;
  sourceUrl: string | null;
  submissionType: WebsiteSubmissionType;
  applicantName: string;
  childName: string | null;
  email: string | null;
  phone: string | null;
  interestedClassOrPosition: string | null;
  preferredVisitDate: string | null;
  message: string;
  assignedDepartment: string;
  assignedTo: string | null;
  assignedToName: string | null;
  status: WebsiteLeadStatus;
  processingStatus: string;
  processingError: string | null;
  destinationModule: string | null;
  destinationRecordId: string | null;
  destinationFamilyId: string | null;
  destinationApplicationId: string | null;
  duplicateOfId: string | null;
  rawPayload: Record<string, unknown>;
  history: TransferHistoryEntry[];
}

export interface HrDocumentView {
  id: string;
  candidateId: string;
  jobApplicationId: string | null;
  docType: HrDocType;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

export interface HrStaffApplicationView {
  id: string;
  applicationCode: string;
  candidateId: string;
  candidateCode: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  highestQualification: string;
  specialisation: string;
  yearsExperience: string;
  tscNumber: string | null;
  summary: string;
  jobPosition: string;
  department: string;
  status: HrApplicationStatus;
  assignedTo: string | null;
  assignedToName: string | null;
  internalNotes: string;
  source: string;
  sourceWebsiteLeadId: string | null;
  appliedAt: string;
  updatedAt: string;
  documents: HrDocumentView[];
}

export interface HrTalentPoolView {
  id: string;
  candidateCode: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  highestQualification: string;
  specialisation: string;
  departmentInterest: string;
  yearsExperience: string;
  tscNumber: string | null;
  summary: string;
  source: string;
  sourceWebsiteLeadId: string | null;
  internalNotes: string;
  assignedTo: string | null;
  assignedToName: string | null;
  createdAt: string;
  updatedAt: string;
  documents: HrDocumentView[];
  linkedApplications: Array<{
    id: string;
    applicationCode: string;
    jobPosition: string;
    department: string;
    status: HrApplicationStatus;
    appliedAt: string;
  }>;
}

export interface HrRecruitmentOverviewData {
  totalApplications: number;
  talentPoolCount: number;
  websiteSourcedCount: number;
  documentsStored: number;
  byStatus: Array<{ status: HrApplicationStatus; count: number }>;
  byDepartment: Array<{ department: string; count: number }>;
  recentApplications: HrStaffApplicationView[];
  recentTalentPool: HrTalentPoolView[];
  recentTransfers: TransferHistoryEntry[];
}
