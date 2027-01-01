import { NextRequest, NextResponse } from "next/server";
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
    const data = await getHrWorkspace(user);
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const id = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    if (action === "add_candidate") {
      data.candidates.unshift({
        id: id(),
        name: String(body.name ?? "").trim(),
        roleTitle: String(body.roleTitle ?? "").trim(),
        department: String(body.department ?? "Academic").trim(),
        requisitionCode: String(body.requisitionCode ?? "REQ-2027").trim(),
        stage: "applied",
        notes: String(body.notes ?? "").trim(),
        appliedAt: new Date().toISOString().slice(0, 10),
      });
    } else if (action === "move_candidate") {
      const stage = body.stage as CandidateStage;
      data.candidates = data.candidates.map((c) =>
        c.id === body.id ? { ...c, stage } : c
      );
    } else if (action === "toggle_onboarding") {
      data.onboarding = data.onboarding.map((item) =>
        item.id === body.id ? { ...item, done: !item.done } : item
      );
    } else if (action === "add_onboarding") {
      data.onboarding.unshift({
        id: id(),
        employeeName: String(body.employeeName ?? "").trim(),
        roleTitle: String(body.roleTitle ?? "").trim(),
        task: String(body.task ?? "").trim(),
        category: (body.category as HrOnboardingItem["category"]) ?? "Checklist",
        done: false,
      });
    } else if (action === "add_employee") {
      data.employees.unshift({
        id: id(),
        name: String(body.name ?? "").trim(),
        title: String(body.title ?? "").trim(),
        department: String(body.department ?? "").trim(),
        reportsTo: String(body.reportsTo ?? "COO").trim(),
        skills: String(body.skills ?? "").trim(),
        status: (body.status as HrEmployee["status"]) ?? "Active",
      });
    } else if (action === "add_leave") {
      data.leaveRequests.unshift({
        id: id(),
        employeeName: String(body.employeeName ?? "").trim(),
        leaveType: (body.leaveType as HrLeaveRequest["leaveType"]) ?? "Annual",
        dates: String(body.dates ?? "").trim(),
        days: Number(body.days ?? 1) || 1,
        status: "Pending",
      });
    } else if (action === "update_leave") {
      const status = body.status as HrLeaveRequest["status"];
      data.leaveRequests = data.leaveRequests.map((l) =>
        l.id === body.id ? { ...l, status } : l
      );
    } else if (action === "add_performance") {
      data.performanceLogs.unshift({
        id: id(),
        employeeName: String(body.employeeName ?? "").trim(),
        kind: (body.kind as HrPerformanceLog["kind"]) ?? "Goal",
        summary: String(body.summary ?? "").trim(),
        date: new Date().toISOString().slice(0, 10),
      });
    } else if (action === "add_compliance") {
      data.complianceDocs.unshift({
        id: id(),
        employeeName: String(body.employeeName ?? "").trim(),
        docName: String(body.docName ?? "").trim(),
        expiresOn: String(body.expiresOn ?? "2027-12-31").trim(),
        status: (body.status as HrComplianceDoc["status"]) ?? "Valid",
      });
    } else {
      return NextResponse.json({ error: "Unknown HR action." }, { status: 400 });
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
