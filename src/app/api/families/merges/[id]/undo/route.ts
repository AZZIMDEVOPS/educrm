import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { undoFamilyMerge } from "@/server/services/merge-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

export async function POST(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const { id: mergeId } = await context.params;

  try {
    const reversed = await undoFamilyMerge({ mergeId, actor: user });
    return NextResponse.json({ merge: reversed });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not undo merge.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
