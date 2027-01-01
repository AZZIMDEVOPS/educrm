export type InquiryPeriodKey = "daily" | "weekly" | "monthly" | "termly" | "all";

export const INQUIRY_PERIOD_OPTIONS: ReadonlyArray<{
  key: InquiryPeriodKey;
  label: string;
  shortLabel: string;
}> = [
  { key: "daily", label: "Daily Inquiries", shortLabel: "Daily" },
  { key: "weekly", label: "Weekly Inquiries", shortLabel: "Weekly" },
  { key: "monthly", label: "Monthly Inquiries", shortLabel: "Monthly" },
  { key: "termly", label: "Termly Inquiries", shortLabel: "Termly" },
  { key: "all", label: "All Inquiries", shortLabel: "All" },
];

export const INQUIRY_CHANNEL_LABELS: Record<string, string> = {
  website: "Website",
  social_media: "Social Media",
  telephone: "Admissions Calls",
  walk_in: "Walk-In",
  open_day: "Open Day",
  qr_code: "QR Codes & Promos",
  referral: "Referral",
  email: "Email",
  other_manual: "Other / Direct",
};

export const INQUIRY_STAGE_LABELS: Record<string, string> = {
  new: "New Inquiry",
  contacted: "Contacted",
  visit_booked: "Visit Booked",
  visit_attended: "Visit Attended",
  application_in_progress: "Application In Progress",
  documents_submitted: "Documents Submitted",
  interview_or_assessment: "Interview / Assessment",
  offer_issued: "Offer Issued",
  offer_accepted: "Offer Accepted",
  enrolled: "Enrolled",
  waitlisted: "Waitlisted",
  lost: "Lost",
};

export function formatInquiryChannel(channel: string): string {
  return INQUIRY_CHANNEL_LABELS[channel] ?? channel.replace(/_/g, " ");
}

export function formatInquiryStage(stage: string): string {
  return INQUIRY_STAGE_LABELS[stage] ?? stage.replace(/_/g, " ");
}

export interface InquiryTrendBucket {
  key: string;
  label: string;
  sublabel?: string;
  count: number;
  isCurrent?: boolean;
}

export interface InquiryBreakdownRow {
  key: string;
  label: string;
  count: number;
}

export interface InquiryRecordItem {
  applicationId: string;
  familyId: string;
  reference: string;
  createdAt: string;
  guardianName: string;
  guardianPhone: string | null;
  childName: string;
  sectionSlug: string | null;
  sectionName: string;
  gradeName: string;
  intakeName: string;
  channel: string;
  channelLabel: string;
  sourceLabel: string;
  stage: string;
  stageLabel: string;
  ownerName: string;
}

export interface InquiriesOverviewData {
  selectedPeriod: InquiryPeriodKey;
  selectedSectionSlug: string;
  selectedChannel: string;
  searchQuery: string;
  canCreate: boolean;
  canOpenFamily: boolean;
  canConvertToApplication: boolean;
  contextLabels: {
    todayLabel: string;
    weekLabel: string;
    monthLabel: string;
    cbcTermLabel: string;
    cambridgeTermLabel: string;
  };
  counts: {
    daily: number;
    weekly: number;
    monthly: number;
    termly: number;
    allTime: number;
  };
  dailySeries: InquiryTrendBucket[];
  weeklySeries: InquiryTrendBucket[];
  monthlySeries: InquiryTrendBucket[];
  termlySeries: InquiryTrendBucket[];
  bySection: InquiryBreakdownRow[];
  byChannel: InquiryBreakdownRow[];
  availableSections: Array<{ id: string; slug: string; name: string }>;
  availableChannels: Array<{ key: string; label: string }>;
  items: InquiryRecordItem[];
  totalMatching: number;
}
