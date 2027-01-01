import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { HR_APPLICATION_STATUSES } from "@/lib/leads-constants";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  canEditHrRecruitment,
  createHrStaffApplication,
  getHrStaffApplications,
  HrRecruitmentError,
  updateHrStaffApplication,
} from "@/server/services/hr-recruitment-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  try {
    const sp = req.nextUrl.searchParams;
    const data = await getHrStaffApplications(user, {
      status: sp.get("status") ?? "all",
      department: sp.get("department") ?? "all",
      assignedTo: sp.get("assignedTo") ?? "all",
      q: sp.get("q") ?? "",
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Failed to load staff applications." }, { status: 500 });
  }
}

const createSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().max(180).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  jobPosition: z.string().trim().min(2).max(160),
  department: z.string().max(120).optional(),
  highestQualification: z.string().max(160).optional(),
  specialisation: z.string().max(160).optional(),
  yearsExperience: z.string().max(80).optional(),
  tscNumber: z.string().max(60).optional().nullable(),
  summary: z.string().max(2000).optional(),
  internalNotes: z.string().max(2000).optional(),
});

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!canEditHrRecruitment(user.role)) {
    return NextResponse.json(
      { error: "Only authorised HR staff can add staff applications." },
      { status: 403 }
    );
  }

  try {
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check required fields." },
        { status: 400 }
      );
    }
    const created = await createHrStaffApplication({
      candidate: {
        fullName: parsed.data.fullName,
        email: parsed.data.email,
        phone: parsed.data.phone,
        highestQualification: parsed.data.highestQualification,
        specialisation: parsed.data.specialisation,
        departmentInterest: parsed.data.department,
        yearsExperience: parsed.data.yearsExperience,
        tscNumber: parsed.data.tscNumber,
        summary: parsed.data.summary,
        source: "HR Direct Entry",
      },
      jobPosition: parsed.data.jobPosition,
      department: parsed.data.department,
      internalNotes: parsed.data.internalNotes,
      assignedTo: user.id,
      actor: user,
    });
    const list = await getHrStaffApplications(user);
    return NextResponse.json({ ok: true, created, ...list }, { status: 201 });
  } catch (err) {
    if (err instanceof HrRecruitmentError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not save staff application." }, { status: 500 });
  }
}

const patchSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(HR_APPLICATION_STATUSES).optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  internalNotes: z.string().max(2000).optional(),
  jobPosition: z.string().trim().min(2).max(160).optional(),
  department: z.string().max(120).optional(),
});

export async function PATCH(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update payload." },
        { status: 400 }
      );
    }
    const updated = await updateHrStaffApplication(parsed.data.id, parsed.data, user);
    return NextResponse.json({ ok: true, ...updated });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Failed to update staff application." }, { status: 500 });
  }
}
