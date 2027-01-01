import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  cancelOutboundMessage,
  editOutboundMessage,
} from "@/server/services/message-service";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const { id } = await context.params;
    const body = await req.json();
    const res = await editOutboundMessage(
      id,
      { subject: String(body.subject ?? ""), body: String(body.body ?? "") },
      user
    );
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not update message." },
      { status: 400 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const { id } = await context.params;
    let reason = "Cancelled by staff";
    let sequenceCancelMode: "skip" | "stop" | undefined;
    try {
      const body = await req.json();
      if (body?.reason) reason = String(body.reason);
      if (body?.sequenceCancelMode === "skip" || body?.sequenceCancelMode === "stop") {
        sequenceCancelMode = body.sequenceCancelMode;
      }
    } catch {
      // optional body
    }
    const updated = await cancelOutboundMessage(id, reason, user, sequenceCancelMode);
    return NextResponse.json({ message: updated });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not cancel message." },
      { status: 400 }
    );
  }
}
