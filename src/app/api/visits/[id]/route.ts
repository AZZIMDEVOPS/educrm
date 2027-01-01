import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { updateVisitStatus } from "@/server/services/visit-service";
import { getHostClashNotice } from "@/server/services/visit-slot-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

const updateSchema = z.object({
  status: z.enum(["attended", "no_show", "rescheduled", "cancelled"]),
  slotId: z.string().uuid().optional().nullable(),
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
  hostId: z.string().uuid().optional().nullable(),
  notes: z.string().max(500).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: visitId } = await context.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid visit status payload." }, { status: 400 });
  }

  try {
    const visit = await updateVisitStatus({
      visitId,
      status: parsed.data.status,
      slotId: parsed.data.slotId,
      startsAt: parsed.data.startsAt ? new Date(parsed.data.startsAt) : undefined,
      endsAt: parsed.data.endsAt ? new Date(parsed.data.endsAt) : undefined,
      hostId: parsed.data.hostId,
      notes: parsed.data.notes,
      actor: user,
    });
    const notice =
      parsed.data.status === "rescheduled" ? await getHostClashNotice(visit.id) : null;
    return NextResponse.json({ visit, notice });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not update visit.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
