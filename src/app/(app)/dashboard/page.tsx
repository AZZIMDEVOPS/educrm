import { redirect } from "next/navigation";
import { requirePageAuth } from "@/server/auth/session";
import {
  formatRoleLabel,
  getDefaultLandingPath,
  hasCapability,
  type UserRole,
} from "@/server/auth/rbac";
import { getDashboardData } from "@/server/services/dashboard-service";
import { getSchoolMediaFeed } from "@/server/services/school-media-feed";
import {
  canViewInterviewTracker,
  getInterviewTracker,
} from "@/server/services/interview-tracker-service";
import {
  DashboardClient,
  type DashboardQuickLink,
} from "@/components/dashboard/DashboardClient";
import { CooReportsDashboard } from "@/components/dashboard/CooReportsDashboard";

export const dynamic = "force-dynamic";

function roleFunctionsFor(role: UserRole): { roleTitle: string; functions: string[] } {
  switch (role) {
    case "super_admin":
      return {
        roleTitle: formatRoleLabel(role),
        functions: [
          "System Administration",
          "User & Role Management",
          "Full Admissions & Reports",
        ],
      };
    case "leadership":
      return {
        roleTitle: formatRoleLabel(role),
        functions: [
          "Executive Enrolment Totals",
          "Conversion & Funnel Oversight",
          "Management Exports",
        ],
      };
    case "head_of_admissions":
      return {
        roleTitle: formatRoleLabel(role),
        functions: [
          "Admissions Operations",
          "Lead Assignment & Approvals",
          "Pipeline & Bulk Messaging",
        ],
      };
    case "marketing":
      return {
        roleTitle: formatRoleLabel(role),
        functions: [
          "Website & Social Media Feeds",
          "Source & Campaign Analytics",
          "QR Codes & Enquiries",
        ],
      };
    case "admissions_officer":
      return {
        roleTitle: formatRoleLabel(role),
        functions: [
          "Assigned Enquiries & Follow-ups",
          "School Applications for Parents",
          "Campus Visits & Calls",
        ],
      };
    default:
      return { roleTitle: formatRoleLabel(role), functions: [] };
  }
}

function quickLinksFor(role: UserRole): DashboardQuickLink[] {
  const links: DashboardQuickLink[] = [];
  if (hasCapability(role, "enquiry.create")) {
    links.push({ label: "New enquiry", href: "/new-enquiry?mode=new", tone: "primary" });
  }
  if (
    hasCapability(role, "family.edit") &&
    (hasCapability(role, "family.view_all") || hasCapability(role, "family.view_assigned"))
  ) {
    links.push({ label: "Applications", href: "/applications", tone: "secondary" });
  }
  if (hasCapability(role, "pipeline.view")) {
    links.push({ label: "Pipeline", href: "/pipeline", tone: "neutral" });
  }
  if (hasCapability(role, "visit.calendar")) {
    links.push({ label: "Visits", href: "/visits", tone: "neutral" });
  }
  if (hasCapability(role, "settings.sources_qr")) {
    links.push({ label: "QR codes", href: "/qr-codes", tone: "neutral" });
  }
  return links;
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePageAuth();
  const canView =
    hasCapability(user.role, "dashboard.view_all") ||
    hasCapability(user.role, "dashboard.view_own") ||
    hasCapability(user.role, "dashboard.view_source_campaign");

  if (!canView) {
    redirect(getDefaultLandingPath(user.role));
  }

  const sp = await searchParams;
  const intake = typeof sp.intake === "string" ? sp.intake : undefined;
  const section = typeof sp.section === "string" ? sp.section : undefined;

  // Read-only / simplified data & report viewing roles (COO, Admin, Super Admin)
  // Only Admissions Liaison Officer, Communications/ICT Officer and HR input operational data.
  if (
    user.role === "leadership" ||
    user.role === "head_of_admissions" ||
    user.role === "super_admin"
  ) {
    const [initialData, interviewTracker] = await Promise.all([
      getDashboardData(user, {
        intakeId: intake,
        sectionId: section,
      }),
      canViewInterviewTracker(user.role)
        ? getInterviewTracker(user)
        : Promise.resolve(undefined),
    ]);
    const audience =
      user.role === "leadership"
        ? "coo"
        : user.role === "head_of_admissions"
          ? "admin"
          : "super_admin";
    return (
      <CooReportsDashboard
        initialData={initialData}
        interviewTracker={interviewTracker}
        audience={audience}
      />
    );
  }

  const showMediaFeed = user.role === "marketing";
  const showInterviewReport = user.role === "marketing";

  const [initialData, initialMediaFeed, interviewTracker] = await Promise.all([
    getDashboardData(user, {
      intakeId: intake,
      sectionId: section,
    }),
    showMediaFeed ? getSchoolMediaFeed() : Promise.resolve(undefined),
    showInterviewReport ? getInterviewTracker(user) : Promise.resolve(undefined),
  ]);

  return (
    <DashboardClient
      initialData={initialData}
      initialMediaFeed={initialMediaFeed}
      interviewTracker={interviewTracker}
      userName={user.name}
      userRole={user.role}
      roleOverview={roleFunctionsFor(user.role)}
      quickLinks={quickLinksFor(user.role)}
    />
  );
}
