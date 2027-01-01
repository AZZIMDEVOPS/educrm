import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  StageRuleError,
  updateChildApplicationDetails,
} from "@/server/services/stage-service";

const updateChildSchema = z.object({
  childName: z.string().trim().min(1, "Enter the child's name.").max(120).optional(),
  currentSchool: z.string().trim().max(160).nullable().optional(),
  gradeId: z.string().uuid("Choose a valid grade.").optional(),
  intakeId: z.string().uuid("Choose a valid intake.").optional(),
});

export async function PUT(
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

  const parsed = updateChildSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Check the child details." },
      { status: 400 }
    );
  }

  try {
    const result = await updateChildApplicationDetails({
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
    const msg = err instanceof Error ? err.message : "Could not update child details.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
