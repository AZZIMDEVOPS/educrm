import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import {
  ForbiddenError,
  NotFoundError,
  recordStopAllRequest,
} from "@/server/services/family-service";

const schema = z.object({
  guardianId: z.string().uuid("Select a guardian."),
  note: z.string().trim().max(500).optional(),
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
        { error: parsed.error.issues[0]?.message ?? "Invalid stop request." },
        { status: 400 }
      );
    }

    await recordStopAllRequest(
      { familyId: id, guardianId: parsed.data.guardianId, note: parsed.data.note },
      actor
    );

    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not record stop request." },
      { status: 400 }
    );
  }
}
