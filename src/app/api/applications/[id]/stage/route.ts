import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { moveApplicationStage, StageRuleError } from "@/server/services/stage-service";

const moveStageSchema = z.object({
  toStage: z.enum([
    "new",
    "contacted",
    "qualified",
    "application_started",
    "application_complete",
    "interview_or_assessment",
    "offer_issued",
    "accepted",
    "enrolled",
    "waitlisted",
    "lost",
  ]),
  reason: z.string().max(1000).optional(),
  gradeId: z.string().uuid().optional(),
  intakeId: z.string().uuid().optional(),
  offerExpiresAt: z.string().optional(),
  waitlistBypassReason: z.string().max(1000).optional(),
  acceptedAt: z.string().optional(),
  acceptanceMethod: z.string().max(120).optional(),
  acceptanceFeePaid: z.boolean().optional(),
  admissionNumber: z.string().max(80).optional(),
  lostReasonId: z.string().uuid().optional(),
  lostReasonNote: z.string().max(1000).optional(),
  callOutcome: z
    .enum(["answered", "no_answer", "busy", "wrong_number", "not_called"])
    .optional(),
  callSummary: z.string().max(200).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id } = await context.params;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = moveStageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Check the stage move details." },
      { status: 400 }
    );
  }

  try {
    const result = await moveApplicationStage({
      applicationId: id,
      ...parsed.data,
      actor: user,
    });
    return NextResponse.json({ ok: true, result });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    if (err instanceof StageRuleError) {
      return NextResponse.json(
        { error: err.message, code: err.code, details: err.details },
        { status: 400 }
      );
    }
    const msg = err instanceof Error ? err.message : "Could not move stage.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
