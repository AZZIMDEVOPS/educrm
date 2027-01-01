import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { bookVisit } from "@/server/services/visit-service";
import { getHostClashNotice } from "@/server/services/visit-slot-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const bookSchema = z.object({
  applicationId: z.string().uuid(),
  type: z.enum(["tour", "meeting", "assessment"]),
  slotId: z.string().uuid().optional().nullable(),
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
  hostId: z.string().uuid().optional().nullable(),
  notes: z.string().max(500).optional(),
});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: familyId } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = bookSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Check the visit details and try again." }, { status: 400 });
  }

  try {
    const visit = await bookVisit({
      familyId,
      applicationId: parsed.data.applicationId,
      type: parsed.data.type,
      slotId: parsed.data.slotId,
      startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : undefined,
      endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
      hostId: parsed.data.hostId ?? null,
      notes: parsed.data.notes,
      actor: user,
    });
    return NextResponse.json(
      { visit, notice: await getHostClashNotice(visit.id) },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not book visit.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
