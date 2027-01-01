import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  canEditHrRecruitment,
  getHrTalentPool,
  HrRecruitmentError,
  updateHrTalentPoolCandidate,
  upsertHrCandidate,
} from "@/server/services/hr-recruitment-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  try {
    const sp = req.nextUrl.searchParams;
    const data = await getHrTalentPool(user, {
      qualification: sp.get("qualification") ?? "all",
      specialisation: sp.get("specialisation") ?? "all",
      experience: sp.get("experience") ?? "all",
      q: sp.get("q") ?? "",
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Failed to load Talent Pool." }, { status: 500 });
  }
}

const createSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().max(180).optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  highestQualification: z.string().max(160).optional(),
  specialisation: z.string().max(160).optional(),
  departmentInterest: z.string().max(120).optional(),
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
      { error: "Only authorised HR staff can add Talent Pool profiles." },
      { status: 403 }
    );
  }

  try {
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check candidate fields." },
        { status: 400 }
      );
    }
    const created = await upsertHrCandidate({
      ...parsed.data,
      inTalentPool: true,
      source: "HR Direct Entry",
      assignedTo: user.id,
    });
    const list = await getHrTalentPool(user);
    return NextResponse.json({ ok: true, created, ...list }, { status: 201 });
  } catch (err) {
    if (err instanceof HrRecruitmentError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json({ error: "Failed to save Talent Pool candidate." }, { status: 500 });
  }
}

const patchSchema = z.object({
  id: z.string().uuid(),
  highestQualification: z.string().max(160).optional(),
  specialisation: z.string().max(160).optional(),
  departmentInterest: z.string().max(120).optional(),
  yearsExperience: z.string().max(80).optional(),
  tscNumber: z.string().max(60).nullable().optional(),
  internalNotes: z.string().max(2000).optional(),
  assignedTo: z.string().uuid().nullable().optional(),
});

export async function PATCH(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid candidate update." },
        { status: 400 }
      );
    }
    await updateHrTalentPoolCandidate(parsed.data.id, parsed.data, user);
    return NextResponse.json({ ok: true, id: parsed.data.id });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Failed to update candidate." }, { status: 500 });
  }
}
