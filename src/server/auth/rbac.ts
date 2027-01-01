export type UserRole =
  | "super_admin"
  | "head_of_admissions"
  | "admissions_officer"
  | "marketing"
  | "leadership"
  | "front_office"
  | "hr_officer";

export type Capability =
  | "enquiry.create"
  | "family.view_all"
  | "family.view_assigned"
  | "family.view_own_entries"
  | "family.edit"
  | "message.draft_and_release"
  | "message.bulk_release"
  | "pipeline.view"
  | "pipeline.move_stage"
  | "lead.assign"
  | "family.merge"
  | "family.merge_request"
  | "document.view_and_upload"
  | "document.upload_only"
  | "dashboard.view_all"
  | "dashboard.view_aggregate_only"
  | "dashboard.view_own"
  | "dashboard.view_source_campaign"
  | "report.export_detailed"
  | "report.export_aggregate"
  | "settings.users_and_system"
  | "settings.pipeline_templates_sla"
  | "settings.sources_qr"
  | "audit.read"
  | "audit.export"
  | "dpa.view"
  | "dpa.manage"
  | "my_day.view"
  | "visit.calendar"
  | "visit.manage_slots"
  | "hr.view";

const ROLE_CAPABILITIES: Record<UserRole, ReadonlySet<Capability>> = {
  super_admin: new Set<Capability>([
    "enquiry.create",
    "family.view_all",
    "family.view_assigned",
    "family.view_own_entries",
    "family.edit",
    "message.draft_and_release",
    "message.bulk_release",
    "pipeline.view",
    "pipeline.move_stage",
    "lead.assign",
    "family.merge",
    "document.view_and_upload",
    "dashboard.view_all",
    "report.export_detailed",
    "report.export_aggregate",
    "settings.users_and_system",
    "settings.pipeline_templates_sla",
    "settings.sources_qr",
    "audit.read",
    "audit.export",
    "dpa.view",
    "dpa.manage",
    "my_day.view",
    "visit.calendar",
    "visit.manage_slots",
  ]),
  head_of_admissions: new Set<Capability>([
    "enquiry.create",
    "family.view_all",
    "family.view_assigned",
    "family.edit",
    "message.draft_and_release",
    "message.bulk_release",
    "pipeline.view",
    "pipeline.move_stage",
    "lead.assign",
    "family.merge",
    "document.view_and_upload",
    "dashboard.view_all",
    "report.export_detailed",
    "report.export_aggregate",
    "settings.pipeline_templates_sla",
    "audit.read",
    "dpa.view",
    "my_day.view",
    "visit.calendar",
    "visit.manage_slots",
  ]),
  admissions_officer: new Set<Capability>([
    "enquiry.create",
    "family.view_assigned",
    "family.edit",
    "message.draft_and_release",
    "pipeline.view",
    "pipeline.move_stage",
    "family.merge_request",
    "document.view_and_upload",
    "dashboard.view_own",
    "my_day.view",
    "visit.calendar",
  ]),
  marketing: new Set<Capability>([
    "enquiry.create",
    "dashboard.view_source_campaign",
    "dashboard.view_aggregate_only",
    "report.export_aggregate",
    "settings.sources_qr",
  ]),
  leadership: new Set<Capability>([
    "dashboard.view_all",
    "dashboard.view_aggregate_only",
    "report.export_aggregate",
  ]),
  front_office: new Set<Capability>([
    "enquiry.create",
    "family.view_own_entries",
    "document.upload_only",
  ]),
  hr_officer: new Set<Capability>(["hr.view"]),
};

export function hasCapability(role: UserRole, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role]?.has(capability) ?? false;
}

export function requiresMandatoryTwoFactor(_role: UserRole): boolean {
  // Temporarily disabled; restore `role === "super_admin" || role === "head_of_admissions"` to re-enable.
  return false;
}

export function getDefaultLandingPath(role: UserRole): string {
  switch (role) {
    case "admissions_officer":
      return "/my-day";
    case "front_office":
      return "/new-enquiry";
    case "hr_officer":
      return "/hr";
    case "head_of_admissions":
    case "leadership":
    case "marketing":
    case "super_admin":
      return "/dashboard";
  }
}

export function formatRoleLabel(role: UserRole): string {
  switch (role) {
    case "super_admin":
      return "SUPER ADMIN - ICT Officer";
    case "head_of_admissions":
      return "ADMIN";
    case "admissions_officer":
      return "ADMISSIONS LIAISON OFFICER";
    case "marketing":
      return "COMMUNICATIONS/ICT OFFICER";
    case "leadership":
      return "COO";
    case "front_office":
      return "Front Office";
    case "hr_officer":
      return "HR OFFICER";
  }
}

export interface NavItem {
  key:
    | "my-day"
    | "sm-leads"
    | "website-leads"
    | "leads-activations"
    | "leads-billboards"
    | "leads-qr-promos"
    | "leads-walk-ins"
    | "leads-calls"
    | "leads-influencers"
    | "leads-mass-media"
    | "pipeline"
    | "families"
    | "visits"
    | "new-enquiry"
    | "applications"
    | "interviews"
    | "enrolment"
    | "budget"
    | "hr"
    | "hr-recruitment"
    | "hr-staff-applications"
    | "hr-talent-pool"
    | "emails-to-sort"
    | "bulk-email"
    | "dashboard"
    | "qr-codes"
    | "data-requests"
    | "settings";
  label: string;
  href: string;
}

const CHANNEL_LEAD_NAV_ITEMS: NavItem[] = [
  { key: "leads-activations", label: "Activations", href: "/leads/activations" },
  { key: "leads-billboards", label: "Billboards", href: "/leads/billboards" },
  { key: "leads-qr-promos", label: "QR Codes & Promos", href: "/leads/qr-promos" },
  { key: "leads-walk-ins", label: "Walk-Ins", href: "/leads/walk-ins" },
  { key: "leads-calls", label: "Admissions Calls", href: "/leads/calls" },
  { key: "leads-influencers", label: "Influencers", href: "/leads/influencers" },
  { key: "leads-mass-media", label: "Mass Media", href: "/leads/mass-media" },
];

export function isDataInputRole(role: UserRole): boolean {
  return (
    role === "admissions_officer" ||
    role === "marketing" ||
    role === "hr_officer" ||
    role === "front_office"
  );
}

export function getNavItemsForRole(role: UserRole): NavItem[] {
  switch (role) {
    case "hr_officer":
      return [
        { key: "hr", label: "HR Dashboard", href: "/hr" },
        { key: "hr-recruitment", label: "Recruitment Overview", href: "/hr/recruitment" },
        { key: "hr-staff-applications", label: "Staff Applications", href: "/hr/staff-applications" },
        { key: "hr-talent-pool", label: "Talent Pool", href: "/hr/talent-pool" },
        { key: "website-leads", label: "Website Leads", href: "/website-leads" },
      ];
    case "leadership":
      return [
        { key: "dashboard", label: "Executive Reports", href: "/dashboard" },
        { key: "new-enquiry", label: "Inquiries", href: "/new-enquiry" },
        { key: "interviews", label: "Interviews", href: "/interviews" },
        { key: "enrolment", label: "School Enrolment", href: "/enrolment" },
        { key: "budget", label: "Budget", href: "/budget" },
        { key: "sm-leads", label: "SM Leads", href: "/sm-leads" },
        { key: "website-leads", label: "Website Leads", href: "/website-leads" },
        ...CHANNEL_LEAD_NAV_ITEMS,
      ];
    case "head_of_admissions":
      return [
        { key: "dashboard", label: "Reports & Data", href: "/dashboard" },
        { key: "new-enquiry", label: "Inquiries", href: "/new-enquiry" },
        { key: "interviews", label: "Interviews", href: "/interviews" },
        { key: "enrolment", label: "School Enrolment", href: "/enrolment" },
        { key: "budget", label: "Budget", href: "/budget" },
        { key: "sm-leads", label: "SM Leads", href: "/sm-leads" },
        { key: "website-leads", label: "Website Leads", href: "/website-leads" },
        ...CHANNEL_LEAD_NAV_ITEMS,
        { key: "families", label: "Families", href: "/families" },
        { key: "hr-recruitment", label: "Recruitment Overview", href: "/hr/recruitment" },
        { key: "hr-staff-applications", label: "Staff Applications", href: "/hr/staff-applications" },
        { key: "hr-talent-pool", label: "Talent Pool", href: "/hr/talent-pool" },
      ];
    case "super_admin":
      return [
        { key: "dashboard", label: "Reports & Data", href: "/dashboard" },
        { key: "new-enquiry", label: "Inquiries", href: "/new-enquiry" },
        { key: "interviews", label: "Interviews", href: "/interviews" },
        { key: "enrolment", label: "School Enrolment", href: "/enrolment" },
        { key: "budget", label: "Budget", href: "/budget" },
        { key: "sm-leads", label: "SM Leads", href: "/sm-leads" },
        { key: "website-leads", label: "Website Leads", href: "/website-leads" },
        ...CHANNEL_LEAD_NAV_ITEMS,
        { key: "families", label: "Families", href: "/families" },
        { key: "hr-recruitment", label: "Recruitment Overview", href: "/hr/recruitment" },
        { key: "hr-staff-applications", label: "Staff Applications", href: "/hr/staff-applications" },
        { key: "hr-talent-pool", label: "Talent Pool", href: "/hr/talent-pool" },
        { key: "data-requests", label: "Data requests", href: "/data-requests" },
        { key: "settings", label: "Settings", href: "/settings" },
      ];
    case "marketing":
      return [
        { key: "dashboard", label: "Dashboard", href: "/dashboard" },
        { key: "interviews", label: "Interviews", href: "/interviews" },
        { key: "enrolment", label: "School Enrolment", href: "/enrolment" },
        { key: "budget", label: "Budget", href: "/budget" },
        { key: "sm-leads", label: "SM Leads", href: "/sm-leads" },
        { key: "website-leads", label: "Website Leads", href: "/website-leads" },
        ...CHANNEL_LEAD_NAV_ITEMS,
        { key: "new-enquiry", label: "Inquiries", href: "/new-enquiry" },
        { key: "qr-codes", label: "QR codes", href: "/qr-codes" },
      ];
    case "admissions_officer":
      return [
        { key: "my-day", label: "My day", href: "/my-day" },
        { key: "dashboard", label: "Dashboard", href: "/dashboard" },
        { key: "enrolment", label: "School Enrolment", href: "/enrolment" },
        { key: "sm-leads", label: "SM Leads", href: "/sm-leads" },
        { key: "website-leads", label: "Website Leads", href: "/website-leads" },
        ...CHANNEL_LEAD_NAV_ITEMS,
        { key: "pipeline", label: "Pipeline", href: "/pipeline" },
        { key: "families", label: "Families", href: "/families" },
        { key: "visits", label: "Visits", href: "/visits" },
        { key: "new-enquiry", label: "Inquiries", href: "/new-enquiry" },
        { key: "applications", label: "Applications", href: "/applications" },
        { key: "interviews", label: "Interviews", href: "/interviews" },
      ];
    case "front_office":
      return [
        { key: "new-enquiry", label: "Inquiries", href: "/new-enquiry" },
        ...CHANNEL_LEAD_NAV_ITEMS,
        { key: "families", label: "Families", href: "/families" },
      ];
  }
}
