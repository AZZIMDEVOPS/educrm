import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";
import {
  ContentChangedError,
  releaseOutboundMessage,
} from "@/server/services/message-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  try {
    const { id } = await context.params;
    const body = await req.json().catch(() => ({}));
    const expectedContentHash =
      typeof body?.expectedContentHash === "string" ? body.expectedContentHash.trim() : "";
    if (!expectedContentHash) {
      return NextResponse.json(
        { error: "expectedContentHash is required to release a message." },
        { status: 400 }
      );
    }
    const result = await releaseOutboundMessage(
      id,
      {
        expectedContentHash,
        overrideQuietHours: Boolean(body?.overrideQuietHours),
        overrideReason: body?.overrideReason ? String(body.overrideReason) : undefined,
      },
      user
    );
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof ContentChangedError) {
      return NextResponse.json(
        {
          error: err.message,
          code: "CONTENT_CHANGED",
          currentMessage: err.currentMessage,
        },
        { status: 409 }
      );
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not release message." },
      { status: 400 }
    );
  }
}
