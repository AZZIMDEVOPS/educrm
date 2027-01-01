import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  stopAllRunningForSequence,
  updateSequence,
} from "@/server/services/sequence-service";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json(
      { error: "Only Super Admin and Head of Admissions can edit follow-up sequences." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    const updated = await updateSequence(
      id,
      {
        name: body.name !== undefined ? String(body.name) : undefined,
        description:
          body.description !== undefined
            ? body.description
              ? String(body.description)
              : null
            : undefined,
        category:
          body.category === "marketing" || body.category === "service"
            ? body.category
            : undefined,
        validStages: Array.isArray(body.validStages)
          ? body.validStages.map(String)
          : undefined,
        steps: Array.isArray(body.steps) ? body.steps : undefined,
        isActive:
          typeof body.isActive === "boolean" ? body.isActive : undefined,
        approvalStatus:
          body.approvalStatus === "approved" ||
          body.approvalStatus === "awaiting_approval"
            ? body.approvalStatus
            : undefined,
      },
      user
    );
    return NextResponse.json({ sequence: updated });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not update sequence." },
      { status: 400 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json(
      { error: "Only Super Admin and Head of Admissions can stop running sequences." },
      { status: 403 }
    );
  }

  try {
    const { id } = await context.params;
    const body = await req.json();
    if (body?.action === "stop_all") {
      const reason = body.reason ? String(body.reason) : "Stopped all running sequences by admin";
      const result = await stopAllRunningForSequence(id, reason, user);
      return NextResponse.json(result);
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not stop running sequences." },
      { status: 400 }
    );
  }
}
