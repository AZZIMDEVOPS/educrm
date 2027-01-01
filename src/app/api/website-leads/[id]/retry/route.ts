import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { WEBSITE_LEAD_STATUSES } from "@/lib/leads-constants";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  canManageWebsiteLeads,
  routeWebsiteLeadToDestination,
  updateWebsiteLeadAssignment,
} from "@/server/services/website-leads-service";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (!canManageWebsiteLeads(user.role)) {
    return NextResponse.json({ error: "Permission denied." }, { status: 403 });
  }

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid submission ID." }, { status: 400 });
  }

  try {
    const res = await routeWebsiteLeadToDestination(id, undefined, user);
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Could not retry destination sync." }, { status: 500 });
  }
}

const patchSchema = z.object({
  assignedTo: z.string().uuid().nullable().optional(),
  status: z.enum(WEBSITE_LEAD_STATUSES).optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid submission ID." }, { status: 400 });
  }

  try {
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid update payload." }, { status: 400 });
    }
    await updateWebsiteLeadAssignment(id, parsed.data, user);
    return NextResponse.json({ ok: true, id });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json({ error: "Could not update submission." }, { status: 500 });
  }
}
