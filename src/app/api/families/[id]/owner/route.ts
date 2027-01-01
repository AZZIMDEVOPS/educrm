import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import {
  changeFamilyOwner,
  ForbiddenError,
  NotFoundError,
} from "@/server/services/family-service";

const schema = z.object({
  newOwnerId: z.string().uuid("Choose an active staff member."),
  handoverNote: z
    .string()
    .trim()
    .min(3, "A handover note is required when changing owner.")
    .max(2000),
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
        { error: parsed.error.issues[0]?.message ?? "Invalid handover details." },
        { status: 400 }
      );
    }

    const res = await changeFamilyOwner(
      {
        familyId: id,
        newOwnerId: parsed.data.newOwnerId,
        handoverNote: parsed.data.handoverNote,
      },
      actor
    );

    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not change owner." },
      { status: 400 }
    );
  }
}
