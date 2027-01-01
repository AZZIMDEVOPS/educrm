import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  canInputChannelLeads,
  ChannelLeadError,
  pushChannelLeadToInquiries,
  updateChannelLead,
} from "@/server/services/channel-leads-service";

const patchSchema = z.object({
  parentName: z.string().trim().min(2).max(160).optional(),
  phone: z.string().trim().min(7).max(40).optional(),
  email: z.string().max(180).nullable().optional(),
  childName: z.string().max(120).nullable().optional(),
  sectionId: z.string().uuid().nullable().optional(),
  sectionHint: z.string().max(100).nullable().optional(),
  gradeId: z.string().uuid().nullable().optional(),
  sourceDetail: z.string().max(180).optional(),
  handledByName: z.string().max(120).nullable().optional(),
  capturedAt: z.string().max(60).nullable().optional(),
  notes: z.string().max(2000).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid lead ID." }, { status: 400 });
  }

  try {
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid update data." },
        { status: 400 }
      );
    }
    await updateChannelLead(id, parsed.data, user);
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    if (err instanceof ChannelLeadError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Could not update lead." }, { status: 500 });
  }
}

/** Retry pushing a Pending Sync lead into the Inquiries database. */
export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!canInputChannelLeads(user.role)) {
    return NextResponse.json({ error: "Permission denied." }, { status: 403 });
  }

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid lead ID." }, { status: 400 });
  }

  try {
    const result = await pushChannelLeadToInquiries(id, user);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Retry failed." }, { status: 500 });
  }
}
