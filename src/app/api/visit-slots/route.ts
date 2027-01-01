import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isValidYmd, VISIT_TYPES } from "@/lib/visits";
import { requireApiPermission } from "@/server/auth/session";
import { createVisitSlots, listBookableSlots } from "@/server/services/visit-slot-service";
import { visitSlotError } from "./errors";

const listSchema = z.object({ type: z.enum(VISIT_TYPES), familyId: z.string().uuid() });

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter the start and end times.");
const date = z.string().refine(isValidYmd, "Choose a valid date.");
const createSchema = z.object({
  type: z.enum(VISIT_TYPES),
  date,
  startTime: time,
  endTime: time,
  capacity: z
    .number()
    .int("Places must be a whole number.")
    .min(1, "Enter at least 1 place.")
    .max(500, "Enter 500 places or fewer."),
  hostId: z.string().uuid().nullable().optional(),
  note: z.string().max(200, "Keep the note under 200 characters.").optional(),
  repeat: z.enum(["none", "weekly", "school_days"]),
  until: date.optional(),
});

/** Visiting times that a family can be booked into. */
export async function GET(req: NextRequest) {
  try {
    const actor = await requireApiPermission("visit.calendar");
    const parsed = listSchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
    if (!parsed.success) {
      return NextResponse.json({ error: "Choose a visit type." }, { status: 400 });
    }
    return NextResponse.json({ slots: await listBookableSlots(parsed.data, actor) });
  } catch (err) {
    return visitSlotError(err, "Could not load visiting times.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const actor = await requireApiPermission("visit.manage_slots");
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check the details and try again." },
        { status: 400 }
      );
    }
    return NextResponse.json(await createVisitSlots({ ...parsed.data, actor }), { status: 201 });
  } catch (err) {
    return visitSlotError(err, "Could not add the visiting times.");
  }
}
