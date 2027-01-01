import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { deleteVisitSlot, updateVisitSlot } from "@/server/services/visit-slot-service";
import { visitSlotError } from "../errors";

const idSchema = z.string().uuid();
const updateSchema = z.object({
  capacity: z
    .number()
    .int("Places must be a whole number.")
    .min(1, "Enter at least 1 place.")
    .max(500, "Enter 500 places or fewer.")
    .optional(),
  hostId: z.string().uuid().nullable().optional(),
  note: z.string().max(200, "Keep the note under 200 characters.").optional(),
  isOpen: z.boolean().optional(),
});

type Context = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, context: Context) {
  try {
    const actor = await requireApiPermission("visit.manage_slots");
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) {
      return NextResponse.json({ error: "Visiting time not found." }, { status: 404 });
    }
    const parsed = updateSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check the details and try again." },
        { status: 400 }
      );
    }
    await updateVisitSlot({ slotId: id, ...parsed.data, actor });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return visitSlotError(err, "Could not save the visiting time.");
  }
}

export async function DELETE(_req: NextRequest, context: Context) {
  try {
    const actor = await requireApiPermission("visit.manage_slots");
    const { id } = await context.params;
    if (!idSchema.safeParse(id).success) {
      return NextResponse.json({ error: "Visiting time not found." }, { status: 404 });
    }
    await deleteVisitSlot({ slotId: id, actor });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return visitSlotError(err, "Could not remove the visiting time.");
  }
}
