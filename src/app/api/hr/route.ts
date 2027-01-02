import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  getHrWorkspace,
  saveHrWorkspace,
  type CandidateStage,
  type HrComplianceDoc,
  type HrEmployee,
  type HrLeaveRequest,
  type HrOnboardingItem,
  type HrPerformanceLog,
} from "@/server/services/hr-service";
import {
  isoDateSchema,
  optionalSafeTextSchema,
  safeTextSchema,
} from "@/lib/validation";

const hrActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add_candidate"),
    name: safeTextSchema("Candidate name", 2, 160),
    roleTitle: safeTextSchema("Role title", 2, 140),
    department: optionalSafeTextSchema("Department", 80),
    requisitionCode: optionalSafeTextSchema("Requisition code", 40),
    notes: optionalSafeTextSchema("Notes", 1000),
  }),
  z.object({
    action: z.literal("move_candidate"),
    id: safeTextSchema("Candidate ID", 1, 80),
    stage: z.enum(["applied", "screening", "interview", "offer", "hired"]),
  }),
  z.object({
    action: z.literal("toggle_onboarding"),
    id: safeTextSchema("Onboarding item ID", 1, 80),
  }),
  z.object({
    action: z.literal("add_onboarding"),
    employeeName: safeTextSchema("Employee name", 2, 160),
    roleTitle: safeTextSchema("Role title", 2, 140),
    task: safeTextSchema("Onboarding task", 2, 240),
    category: z.enum(["Checklist", "Equipment", "Policy", "E-Sign"]).optional(),
  }),
  z.object({
    action: z.literal("add_employee"),
    name: safeTextSchema("Employee name", 2, 160),
    title: safeTextSchema("Job title", 2, 140),
    department: safeTextSchema("Department", 2, 80),
    reportsTo: optionalSafeTextSchema("Reports to", 120),
    skills: optionalSafeTextSchema("Skills", 300),
    status: z.enum(["Active", "On Leave", "Probation"]).optional(),
  }),
  z.object({
    action: z.literal("add_leave"),
    employeeName: safeTextSchema("Employee name", 2, 160),
    leaveType: z.enum(["Annual", "Sick", "Overtime", "Compassionate"]).optional(),
    dates: safeTextSchema("Leave dates", 2, 80),
    days: z.coerce.number().int().min(1, "Days must be at least 1.").max(365, "Days cannot exceed 365."),
  }),
  z.object({
    action: z.literal("update_leave"),
    id: safeTextSchema("Leave request ID", 1, 80),
    status: z.enum(["Pending", "Approved", "Declined"]),
  }),
  z.object({
    action: z.literal("add_performance"),
    employeeName: safeTextSchema("Employee name", 2, 160),
    kind: z.enum(["Goal", "360 Review", "Training", "Recognition"]).optional(),
    summary: safeTextSchema("Summary", 3, 600),
  }),
  z.object({
    action: z.literal("add_compliance"),
    employeeName: safeTextSchema("Employee name", 2, 160),
    docName: safeTextSchema("Document name", 2, 180),
    expiresOn: isoDateSchema.optional(),
    status: z.enum(["Valid", "Expiring Soon", "Expired"]).optional(),
  }),
]);

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  try {
    const data = await getHrWorkspace(user);
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Failed to load HR workspace." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const raw = await req.json().catch(() => null);
    const parsed = hrActionSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid HR request payload." },
        { status: 400 }
      );
    }

    const data = await getHrWorkspace(user);
    const body = parsed.data;
    const id = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (body.action === "add_candidate") {
      data.candidates.unshift({
        id: id(),
        name: body.name,
        roleTitle: body.roleTitle,
        department: body.department || "Academic",
        requisitionCode: body.requisitionCode || "REQ-2027",
        stage: "applied",
        notes: body.notes,
        appliedAt: new Date().toISOString().slice(0, 10),
      });
    } else if (body.action === "move_candidate") {
      const stage = body.stage as CandidateStage;
      data.candidates = data.candidates.map((c) =>
        c.id === body.id ? { ...c, stage } : c
      );
    } else if (body.action === "toggle_onboarding") {
      data.onboarding = data.onboarding.map((item) =>
        item.id === body.id ? { ...item, done: !item.done } : item
      );
    } else if (body.action === "add_onboarding") {
      data.onboarding.unshift({
        id: id(),
        employeeName: body.employeeName,
        roleTitle: body.roleTitle,
        task: body.task,
        category: (body.category as HrOnboardingItem["category"]) ?? "Checklist",
        done: false,
      });
    } else if (body.action === "add_employee") {
      data.employees.unshift({
        id: id(),
        name: body.name,
        title: body.title,
        department: body.department,
        reportsTo: body.reportsTo || "COO",
        skills: body.skills,
        status: (body.status as HrEmployee["status"]) ?? "Active",
      });
    } else if (body.action === "add_leave") {
      data.leaveRequests.unshift({
        id: id(),
        employeeName: body.employeeName,
        leaveType: (body.leaveType as HrLeaveRequest["leaveType"]) ?? "Annual",
        dates: body.dates,
        days: body.days,
        status: "Pending",
      });
    } else if (body.action === "update_leave") {
      const status = body.status as HrLeaveRequest["status"];
      data.leaveRequests = data.leaveRequests.map((l) =>
        l.id === body.id ? { ...l, status } : l
      );
    } else if (body.action === "add_performance") {
      data.performanceLogs.unshift({
        id: id(),
        employeeName: body.employeeName,
        kind: (body.kind as HrPerformanceLog["kind"]) ?? "Goal",
        summary: body.summary,
        date: new Date().toISOString().slice(0, 10),
      });
    } else if (body.action === "add_compliance") {
      data.complianceDocs.unshift({
        id: id(),
        employeeName: body.employeeName,
        docName: body.docName,
        expiresOn: body.expiresOn || "2027-12-31",
        status: (body.status as HrComplianceDoc["status"]) ?? "Valid",
      });
    }

    const saved = await saveHrWorkspace(data, user);
    return NextResponse.json(saved);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Failed to update HR workspace." }, { status: 500 });
  }
}
