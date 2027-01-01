import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import {
  completeAndSetNextStep,
  ForbiddenError,
  NotFoundError,
} from "@/server/services/family-service";

const schema = z.object({
  completeTaskId: z.string().uuid().nullable().optional(),
  outcome: z.string().trim().max(500).optional(),
  nextTitle: z.string().trim().min(2, "Enter the next step.").max(200),
  nextType: z.enum(["call", "email", "meeting", "other"]).default("call"),
  nextDueAt: z.string().min(1, "Choose a date and time for the next step."),
  applicationId: z.string().uuid().nullable().optional(),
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
        { error: parsed.error.issues[0]?.message ?? "Invalid next step." },
        { status: 400 }
      );
    }

    const task = await completeAndSetNextStep(
      {
        familyId: id,
        completeTaskId: parsed.data.completeTaskId ?? null,
        outcome: parsed.data.outcome,
        nextTitle: parsed.data.nextTitle,
        nextType: parsed.data.nextType,
        nextDueAt: new Date(parsed.data.nextDueAt),
        applicationId: parsed.data.applicationId ?? null,
      },
      actor
    );

    return NextResponse.json({ ok: true, task }, { status: 201 });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not save next step." },
      { status: 400 }
    );
  }
}
