import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  SmLeadValidationError,
  transferSmLead,
} from "@/server/services/sm-leads-service";

const transferSchema = z.object({
  destination: z.enum(["inquiries", "applications"]),
  childName: z.string().trim().max(120).optional(),
  gradeId: z.string().uuid().optional(),
  intakeId: z.string().uuid().optional(),
  phone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export async function POST(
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
    const parsed = transferSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid transfer request." },
        { status: 400 }
      );
    }

    const result = await transferSmLead(id, parsed.data, user);
    return NextResponse.json(result);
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
    const msg = err instanceof Error ? err.message : "Could not transfer lead.";
    console.error("POST /api/sm-leads/[id]/transfer error:", err);
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
