import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import { reopenApplication, StageRuleError } from "@/server/services/stage-service";

const reopenSchema = z.object({
  note: z.string().max(500).optional(),
  nextStepTitle: z.string().max(240).optional(),
  nextStepDueAt: z.string().optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id } = await context.params;
  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const parsed = reopenSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid reopen request." }, { status: 400 });
  }

  try {
    const result = await reopenApplication({
      applicationId: id,
      note: parsed.data.note,
      nextStepTitle: parsed.data.nextStepTitle,
      nextStepDueAt: parsed.data.nextStepDueAt,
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
    const msg = err instanceof Error ? err.message : "Could not reopen application.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
