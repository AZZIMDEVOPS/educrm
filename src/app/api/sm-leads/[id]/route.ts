import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { SM_LEAD_STATUSES } from "@/lib/leads-constants";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  reviewSmLead,
  SmLeadValidationError,
} from "@/server/services/sm-leads-service";

const patchSchema = z.object({
  markReviewed: z.boolean().optional(),
  status: z.enum(SM_LEAD_STATUSES).optional(),
  assignedTo: z.string().uuid().nullable().optional(),
  fullName: z.string().trim().min(2).max(160).optional(),
  phone: z.string().max(40).nullable().optional(),
  email: z.string().max(180).nullable().optional(),
  interestedClass: z.string().max(120).nullable().optional(),
  gradeId: z.string().uuid().nullable().optional(),
  intakeId: z.string().uuid().nullable().optional(),
  reviewNotes: z.string().max(2000).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid lead ID." }, { status: 400 });
  }

  try {
    const raw = await req.json().catch(() => null);
    const parsed = patchSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid review data." },
        { status: 400 }
      );
    }

    const updated = await reviewSmLead(id, parsed.data, user);
    return NextResponse.json({ ok: true, ...updated });
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    console.error("PATCH /api/sm-leads/[id] error:", err);
    return NextResponse.json({ error: "Could not update lead." }, { status: 500 });
  }
}
