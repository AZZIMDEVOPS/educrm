import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import {
  ForbiddenError,
  logFamilyActivity,
  NotFoundError,
} from "@/server/services/family-service";

const CALL_OUTCOMES = ["answered", "no_answer", "busy", "wrong_number"] as const;

const schema = z
  .object({
    type: z.enum(["call", "note", "meeting"]),
    summary: z.string().trim().min(2, "Enter a short summary.").max(200),
    body: z.string().trim().max(2000).optional(),
    outcome: z.string().trim().max(80).optional(),
    applicationId: z.string().uuid().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.type === "call") {
      if (
        !val.outcome ||
        !(CALL_OUTCOMES as readonly string[]).includes(val.outcome)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["outcome"],
          message:
            "Choose a call outcome (Answered, No answer, Busy, or Wrong number).",
        });
      }
    }
  });

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await requireApiPermission();
    const { id } = await context.params;
    const body = await request.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid activity." },
        { status: 400 }
      );
    }

    const created = await logFamilyActivity(
      { familyId: id, ...parsed.data },
      actor
    );
    return NextResponse.json({ ok: true, activity: created }, { status: 201 });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    console.error("POST /api/families/[id]/activities error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save." },
      { status: 400 }
    );
  }
}
