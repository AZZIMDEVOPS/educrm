import { eq } from "drizzle-orm";
import { db } from "@/db";
import { systemSettings } from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { ForbiddenError } from "./family-service";

const HR_KEY = "hr_workspace_v1";

export type CandidateStage = "applied" | "screening" | "interview" | "offer" | "hired";

export interface HrCandidate {
  id: string;
  name: string;
  roleTitle: string;
  department: string;
  requisitionCode: string;
  stage: CandidateStage;
  notes: string;
  appliedAt: string;
}

export interface HrOnboardingItem {
  id: string;
  employeeName: string;
  roleTitle: string;
  task: string;
  category: "Equipment & IT" | "Policy & E-Sign" | "Checklist";
  done: boolean;
}

export interface HrEmployee {
  id: string;
  name: string;
  title: string;
  department: string;
  reportsTo: string;
  skills: string;
  status: "Active" | "On Leave" | "Probation";
}

export interface HrLeaveRequest {
  id: string;
  employeeName: string;
  leaveType: "Annual" | "Sick" | "Maternity / Paternity" | "Study" | "Overtime / Shift";
  dates: string;
  days: number;
  status: "Pending" | "Approved" | "Declined";
}

export interface HrPerformanceLog {
  id: string;
  employeeName: string;
  kind: "Goal" | "360° Review" | "Training" | "Recognition";
  summary: string;
  date: string;
}

export interface HrComplianceDoc {
  id: string;
  employeeName: string;
  docName: string;
  expiresOn: string;
  status: "Valid" | "Expiring Soon" | "Action Needed";
}

export interface HrWorkspaceData {
  candidates: HrCandidate[];
  onboarding: HrOnboardingItem[];
  employees: HrEmployee[];
  leaveRequests: HrLeaveRequest[];
  performanceLogs: HrPerformanceLog[];
  complianceDocs: HrComplianceDoc[];
}

const DEFAULT_HR_DATA: HrWorkspaceData = {
  candidates: [
    {
      id: "cand-1",
      name: "Grace Njeri",
      roleTitle: "Senior School Chemistry Teacher",
      department: "Senior School",
      requisitionCode: "REQ-2027-01",
      stage: "interview",
      notes: "TSC registered; strong KCSE & CBC STEM lab background.",
      appliedAt: "2027-01-01",
    },
    {
      id: "cand-2",
      name: "Samuel Kiprop",
      roleTitle: "ICT Support Technician",
      department: "ICT & Systems",
      requisitionCode: "REQ-2027-02",
      stage: "offer",
      notes: "Passed practical network & classroom AV assessment.",
      appliedAt: "2027-01-01",
    },
    {
      id: "cand-3",
      name: "Beatrice Auma",
      roleTitle: "Lower Primary Teacher",
      department: "Primary",
      requisitionCode: "REQ-2027-03",
      stage: "screening",
      notes: "B.Ed Early Childhood & Primary; 5 years experience.",
      appliedAt: "2027-01-01",
    },
  ],
  onboarding: [
    {
      id: "onb-1",
      employeeName: "Samuel Kiprop",
      roleTitle: "ICT Support Technician",
      task: "Laptop, staff email & biometrics access setup",
      category: "Equipment & IT",
      done: true,
    },
    {
      id: "onb-2",
      employeeName: "Samuel Kiprop",
      roleTitle: "ICT Support Technician",
      task: "Child Safeguarding & Staff Code of Conduct e-signature",
      category: "Policy & E-Sign",
      done: false,
    },
    {
      id: "onb-3",
      employeeName: "Beatrice Auma",
      roleTitle: "Lower Primary Teacher",
      task: "TSC Certificate, Good Conduct & NSSF/SHIF verification",
      category: "Checklist",
      done: false,
    },
  ],
  employees: [
    {
      id: "emp-1",
      name: "COO",
      title: "Chief Operating Officer",
      department: "Executive",
      reportsTo: "Board of Directors",
      skills: "School Operations, Strategy, Finance",
      status: "Active",
    },
    {
      id: "emp-2",
      name: "ADMIN",
      title: "Admissions Administrator",
      department: "Admissions",
      reportsTo: "COO",
      skills: "Admissions Pipeline, Parent Relations",
      status: "Active",
    },
    {
      id: "emp-3",
      name: "ADMISSIONS LIAISON OFFICER",
      title: "Admissions Liaison Officer",
      department: "Admissions",
      reportsTo: "ADMIN",
      skills: "Family Onboarding, Campus Tours, Calls",
      status: "Active",
    },
    {
      id: "emp-4",
      name: "COMMUNICATIONS/ICT OFFICER",
      title: "Communications & ICT Officer",
      department: "Communications & ICT",
      reportsTo: "COO",
      skills: "Digital Media, Web Portals, Brand",
      status: "Active",
    },
    {
      id: "emp-5",
      name: "SUPER ADMIN - ICT Officer",
      title: "ICT Officer & System Admin",
      department: "ICT & Systems",
      reportsTo: "COO",
      skills: "Infrastructure, Security, CRM Admin",
      status: "Active",
    },
    {
      id: "emp-6",
      name: "HR OFFICER",
      title: "Human Resources Officer",
      department: "Human Resources",
      reportsTo: "COO",
      skills: "Recruitment, Compliance, Staff Welfare",
      status: "Active",
    },
  ],
  leaveRequests: [
    {
      id: "lv-1",
      employeeName: "ADMISSIONS LIAISON OFFICER",
      leaveType: "Annual",
      dates: "15 Jan – 17 Jan 2027",
      days: 3,
      status: "Pending",
    },
    {
      id: "lv-2",
      employeeName: "COMMUNICATIONS/ICT OFFICER",
      leaveType: "Overtime / Shift",
      dates: "Open Day (Sat 10 Jan)",
      days: 1,
      status: "Approved",
    },
  ],
  performanceLogs: [
    {
      id: "perf-1",
      employeeName: "ADMISSIONS LIAISON OFFICER",
      kind: "Goal",
      summary: "Maintain 95%+ same-day first response on Term 1 & Term 2 enquiries.",
      date: "2027-01-01",
    },
    {
      id: "perf-2",
      employeeName: "COMMUNICATIONS/ICT OFFICER",
      kind: "Recognition",
      summary: "Launched Moi Educational Centre Senior & Primary digital application portals.",
      date: "2027-01-01",
    },
    {
      id: "perf-3",
      employeeName: "HR OFFICER",
      kind: "Training",
      summary: "Completed Kenya Employment Act & Data Protection compliance workshop.",
      date: "2027-01-01",
    },
  ],
  complianceDocs: [
    {
      id: "doc-1",
      employeeName: "All Teaching Staff",
      docName: "TSC Registration & Practicing Certificates",
      expiresOn: "2027-12-31",
      status: "Valid",
    },
    {
      id: "doc-2",
      employeeName: "Samuel Kiprop",
      docName: "Certificate of Good Conduct (DCI)",
      expiresOn: "2027-01-20",
      status: "Expiring Soon",
    },
    {
      id: "doc-3",
      employeeName: "All Staff",
      docName: "Signed Child Safeguarding Policy (2027)",
      expiresOn: "2027-01-31",
      status: "Action Needed",
    },
  ],
};

function assertHrAccess(user: SessionUser) {
  if (!hasCapability(user.role, "hr.view")) {
    throw new ForbiddenError("Only the HR Officer can access the HR Dashboard.");
  }
}

export async function getHrWorkspace(user: SessionUser): Promise<HrWorkspaceData> {
  assertHrAccess(user);
  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, HR_KEY))
    .limit(1);

  if (!row?.value || typeof row.value !== "object") {
    return structuredClone(DEFAULT_HR_DATA);
  }
  const v = row.value as Partial<HrWorkspaceData>;
  return {
    candidates: Array.isArray(v.candidates) ? v.candidates : DEFAULT_HR_DATA.candidates,
    onboarding: Array.isArray(v.onboarding) ? v.onboarding : DEFAULT_HR_DATA.onboarding,
    employees: Array.isArray(v.employees) ? v.employees : DEFAULT_HR_DATA.employees,
    leaveRequests: Array.isArray(v.leaveRequests) ? v.leaveRequests : DEFAULT_HR_DATA.leaveRequests,
    performanceLogs: Array.isArray(v.performanceLogs)
      ? v.performanceLogs
      : DEFAULT_HR_DATA.performanceLogs,
    complianceDocs: Array.isArray(v.complianceDocs)
      ? v.complianceDocs
      : DEFAULT_HR_DATA.complianceDocs,
  };
}

export async function saveHrWorkspace(
  data: HrWorkspaceData,
  actor: SessionUser
): Promise<HrWorkspaceData> {
  assertHrAccess(actor);
  await db
    .insert(systemSettings)
    .values({
      key: HR_KEY,
      value: data,
      description: "HR Dashboard workspace data",
      updatedBy: actor.id,
    })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: {
        value: data,
        updatedBy: actor.id,
        updatedAt: new Date(),
      },
    });
  return data;
}
