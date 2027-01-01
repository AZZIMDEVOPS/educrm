import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { getMergePreview } from "@/server/services/merge-service";
import { ForbiddenError, NotFoundError } from "@/server/services/family-service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const sourceFamilyId = req.nextUrl.searchParams.get("sourceFamilyId")?.trim() ?? "";
  const targetFamilyId = req.nextUrl.searchParams.get("targetFamilyId")?.trim() ?? "";

  if (!sourceFamilyId || !targetFamilyId) {
    return NextResponse.json(
      { error: "sourceFamilyId and targetFamilyId are required." },
      { status: 400 }
    );
  }

  try {
    const preview = await getMergePreview({
      sourceFamilyId,
      targetFamilyId,
      actor: user,
    });
    return NextResponse.json(preview);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    const msg = err instanceof Error ? err.message : "Could not load merge preview.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
