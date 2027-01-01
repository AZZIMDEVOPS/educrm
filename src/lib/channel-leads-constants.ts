/**
 * Client-safe constants and types for:
 * 3. Activations (Mall Activations, Churches, Estates Activation)
 * 4. Billboards
 * 5. QR Codes & Promos
 * 6. Walk-Ins
 * 7. Calls — Admissions Contact Numbers
 * 8. Influencers
 * 9. Mass Media (TV, Radio & Print — Citizen TV, KTN, NTV, etc.)
 */

export const CHANNEL_LEAD_TYPES = [
  "activation",
  "billboard",
  "qr_promo",
  "walk_in",
  "admissions_call",
  "influencer",
  "mass_media",
] as const;
export type ChannelLeadType = (typeof CHANNEL_LEAD_TYPES)[number];

export const CHANNEL_SLUGS = [
  "activations",
  "billboards",
  "qr-promos",
  "walk-ins",
  "calls",
  "influencers",
  "mass-media",
] as const;
export type ChannelSlug = (typeof CHANNEL_SLUGS)[number];

export interface ChannelMetaConfig {
  type: ChannelLeadType;
  slug: ChannelSlug;
  title: string;
  sidebarLabel: string;
  eyebrow: string;
  subtitle: string;
  codePrefix: string;
  sourceDetailLabel: string;
  sourceDetailPlaceholder: string;
  defaultSourceSuggestions: string[];
  handledByLabel: string;
  dateTimeLabel: string;
}

export const CHANNEL_CONFIGS: Record<ChannelSlug, ChannelMetaConfig> = {
  activations: {
    type: "activation",
    slug: "activations",
    title: "Activations Leads",
    sidebarLabel: "Activations",
    eyebrow: "Lead Capture · Mall Activations, Churches & Estates Activation",
    subtitle:
      "Record parent details and interested school grade across Mall Activations, Churches, and Estates Activations. Every lead pushes directly into the Inquiries database.",
    codePrefix: "ACT",
    sourceDetailLabel: "Activation Category & Venue (Mall / Church / Estate)",
    sourceDetailPlaceholder: "e.g. Mall Activation — Sarit Centre, Church Activation — CITAM, Estate Activation — South C",
    defaultSourceSuggestions: [
      "Mall Activation — Sarit Centre",
      "Mall Activation — The Hub Karen",
      "Mall Activation — Galleria Mall",
      "Mall Activation — Two Rivers / Junction",
      "Church Activation — Sunday Outreach Desk",
      "Church Activation — Youth & Family Sunday",
      "Estate Activation — South C / Nairobi West",
      "Estate Activation — Lang'ata / Karen",
      "Estate Activation — Kilimani / Lavington",
    ],
    handledByLabel: "Activation Officer / Rep",
    dateTimeLabel: "Activation Date & Time",
  },
  billboards: {
    type: "billboard",
    slug: "billboards",
    title: "Billboards Leads",
    sidebarLabel: "Billboards",
    eyebrow: "Lead Capture · Outdoor & Billboard Campaigns",
    subtitle:
      "Track parent enquiries generated from school billboards and outdoor signage, automatically pushed into the Inquiries database.",
    codePrefix: "BLB",
    sourceDetailLabel: "Billboard Location / Campaign",
    sourceDetailPlaceholder: "e.g. Lang'ata Road Billboard, Mombasa Road Junction",
    defaultSourceSuggestions: [
      "Lang'ata Road Billboard",
      "Mombasa Road / Nyayo Stadium Billboard",
      "Nairobi West Mai Mahiu Rd Signage",
      "Southern Bypass Billboard",
      "Ngong Road / Karen Billboard",
    ],
    handledByLabel: "Recorded By",
    dateTimeLabel: "Enquiry Date & Time",
  },
  "qr-promos": {
    type: "qr_promo",
    slug: "qr-promos",
    title: "QR Codes & Promos Leads",
    sidebarLabel: "QR Codes & Promos",
    eyebrow: "Lead Capture · QR Placements & Promotional Campaigns",
    subtitle:
      "Capture and monitor leads from QR codes, flyers, brochures, and promotional codes, synced automatically to Inquiries.",
    codePrefix: "QRP",
    sourceDetailLabel: "QR Placement / Promo Code",
    sourceDetailPlaceholder: "e.g. Admissions Brochure QR, TERM1-2027 Promo",
    defaultSourceSuggestions: [
      "Admissions Prospectus QR Code",
      "Open Day Flyer QR Code",
      "School Gate Banner QR Code",
      "Cambridge 2026-2027 Promo Code",
      "Term 1 2027 Admissions Promo",
    ],
    handledByLabel: "Recorded By",
    dateTimeLabel: "Scan / Enquiry Date & Time",
  },
  "walk-ins": {
    type: "walk_in",
    slug: "walk-ins",
    title: "Walk-Ins Leads",
    sidebarLabel: "Walk-Ins",
    eyebrow: "Lead Capture · Campus Walk-Ins & Reception",
    subtitle:
      "Log parents and families walking into the school campus and push their details straight into the Inquiries database.",
    codePrefix: "WLK",
    sourceDetailLabel: "Campus Desk / Entry Point",
    sourceDetailPlaceholder: "e.g. Main Reception Desk, Senior School Admissions Office",
    defaultSourceSuggestions: [
      "Main Administration Reception",
      "Admissions Office Desk",
      "Primary & Cambridge Campus Desk",
      "Senior School (MECHS) Office",
    ],
    handledByLabel: "Received By",
    dateTimeLabel: "Walk-In Date & Time",
  },
  calls: {
    type: "admissions_call",
    slug: "calls",
    title: "Admissions Contact Calls",
    sidebarLabel: "Admissions Calls",
    eyebrow: "Lead Capture · Admissions Contact Numbers",
    subtitle:
      "Manually log incoming calls to the official Admissions contact numbers with parent details, school section interested in, date and time — automatically updated into the Inquiries database.",
    codePrefix: "CAL",
    sourceDetailLabel: "Admissions Contact Number Called",
    sourceDetailPlaceholder: "Select or enter school phone line",
    defaultSourceSuggestions: [
      "+254 702 090 213 (Main Admissions)",
      "+254 797 339 900 (Admissions Mobile)",
      "020-6004155 (Main Switchboard)",
      "020-6008895 (Senior School Line)",
    ],
    handledByLabel: "Staff Who Took the Call",
    dateTimeLabel: "Call Date & Time",
  },
  influencers: {
    type: "influencer",
    slug: "influencers",
    title: "Influencer Leads",
    sidebarLabel: "Influencers",
    eyebrow: "Lead Capture · Influencer Referrals & Creator Campaigns",
    subtitle:
      "Record parents who call or reach out citing a specific influencer, content creator, or brand ambassador — automatically pushed to the Inquiries database with attribution.",
    codePrefix: "INF",
    sourceDetailLabel: "Influencer Name / Handle & Platform",
    sourceDetailPlaceholder: "e.g. Influencer Name (@handle — Instagram / TikTok / YouTube)",
    defaultSourceSuggestions: [
      "Instagram Parenting Influencer",
      "TikTok Education Creator",
      "YouTube Family Vlogger",
      "Radio / Media Personality",
      "LinkedIn Education Ambassador",
      "Facebook Parenting Community Host",
    ],
    handledByLabel: "Recorded By (Staff Member)",
    dateTimeLabel: "Call / Enquiry Date & Time",
  },
  "mass-media": {
    type: "mass_media",
    slug: "mass-media",
    title: "Mass Media Leads (TV, Radio & Print)",
    sidebarLabel: "Mass Media",
    eyebrow: "Lead Capture · TV, Radio & Print Campaigns",
    subtitle:
      "Track parent enquiries generated from TV stations (Citizen TV, KTN, NTV, K24, TV47, KBC), Radio stations, and Print media — automatically pushed into the Inquiries database.",
    codePrefix: "MED",
    sourceDetailLabel: "TV Station, Radio Station or Print Outlet",
    sourceDetailPlaceholder: "Select a station below or specify show / ad slot",
    defaultSourceSuggestions: [
      "Citizen TV",
      "KTN News",
      "KTN Home",
      "NTV",
      "K24 TV",
      "TV47",
      "KBC Channel 1",
      "Inooro TV",
      "Ramogi TV",
      "Classic 105 FM",
      "Kiss 100 FM",
      "Radio Citizen",
      "Capital FM",
      "Radio Jambo",
      "Daily Nation (Print)",
      "The Standard (Print)",
    ],
    handledByLabel: "Recorded By (Staff Member)",
    dateTimeLabel: "Enquiry Date & Time",
  },
};

export const CHANNEL_TYPE_TO_SLUG: Record<ChannelLeadType, ChannelSlug> = {
  activation: "activations",
  billboard: "billboards",
  qr_promo: "qr-promos",
  walk_in: "walk-ins",
  admissions_call: "calls",
  influencer: "influencers",
  mass_media: "mass-media",
};

export interface ChannelLeadView {
  id: string;
  leadCode: string;
  channelType: ChannelLeadType;
  capturedAt: string;
  parentName: string;
  phone: string;
  email: string | null;
  childName: string | null;
  sectionId: string | null;
  sectionName: string | null;
  gradeId: string | null;
  gradeName: string | null;
  intakeId: string | null;
  intakeName: string | null;
  sourceDetail: string;
  handledByName: string | null;
  notes: string;
  status: string;
  syncError: string | null;
  familyId: string | null;
  applicationId: string | null;
  applicationReference: string | null;
  applicationStage: string | null;
  duplicateFamilyId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelLeadsSummary {
  total: number;
  pushedToInquiries: number;
  convertedToApplications: number;
  pendingSync: number;
  todayCount: number;
}
