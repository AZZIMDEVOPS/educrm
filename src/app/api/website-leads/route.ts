import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  canManageWebsiteLeads,
  getWebsiteLeadsDashboard,
  ingestWebsiteSubmission,
} from "@/server/services/website-leads-service";
import {
  optionalEmailSchema,
  optionalPhoneSchema,
  optionalSafeTextSchema,
  safeTextSchema,
} from "@/lib/validation";

const manualWebsiteLeadSchema = z
  .object({
    applicantName: safeTextSchema("Applicant name", 2, 160).optional(),
    fullName: safeTextSchema("Full name", 2, 160).optional(),
    candidateName: safeTextSchema("Candidate name", 2, 160).optional(),
    parentName: safeTextSchema("Parent name", 2, 160).optional(),
    email: optionalEmailSchema,
    phone: optionalPhoneSchema,
    message: optionalSafeTextSchema("Message", 2500),
    originForm: optionalSafeTextSchema("Originating form", 160),
    interestedClassOrPosition: optionalSafeTextSchema("Interested class or position", 160),
  })
  .passthrough()
  .refine(
    (v) => Boolean(v.applicantName || v.fullName || v.candidateName || v.parentName || v.email || v.phone),
    { message: "Provide at least an applicant name, email, or phone number." }
  );

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const sp = req.nextUrl.searchParams;
    const data = await getWebsiteLeadsDashboard(user, {
      submissionType: sp.get("submissionType") ?? "all",
      department: sp.get("department") ?? "all",
      status: sp.get("status") ?? "all",
      q: sp.get("q") ?? "",
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("GET /api/website-leads error:", err);
    return NextResponse.json({ error: "Failed to load Website Leads." }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!canManageWebsiteLeads(user.role)) {
    return NextResponse.json(
      { error: "You do not have permission to submit Website Leads." },
      { status: 403 }
    );
  }

  try {
    const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = manualWebsiteLeadSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid submission payload." },
        { status: 400 }
      );
    }
    const created = await ingestWebsiteSubmission(raw!, { actor: user });
    const data = await getWebsiteLeadsDashboard(user);
    return NextResponse.json({ ok: true, created, data }, { status: 201 });
  } catch (err) {
    console.error("POST /api/website-leads error:", err);
    return NextResponse.json({ error: "Could not ingest submission." }, { status: 500 });
  }
}
