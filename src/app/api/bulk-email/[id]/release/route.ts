import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { releaseBulkEmailBatch } from "@/server/services/bulk-email-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await getSessionUser();
    if (!actor) return NextResponse.json({ error: "Not signed in." }, { status: 401 });
    const { id } = await context.params;
    const body = (await req.json().catch(() => ({}))) as { confirmedCount?: number };
    const batch = await releaseBulkEmailBatch(
      id,
      { confirmedCount: Number(body.confirmedCount) },
      actor
    );
    return NextResponse.json({ batch });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const status = (err as { status?: number })?.status ?? 400;
    const message = err instanceof Error ? err.message : "Could not release bulk email batch.";
    return NextResponse.json({ error: message }, { status });
  }
}
