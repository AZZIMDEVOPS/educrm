import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { clearEmailBounceBlock } from "@/server/services/bounce-service";
import { ForbiddenError } from "@/server/services/family-service";

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  // Role check FIRST
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json(
      { error: "Only Super Admin and Head of Admissions can clear an email bounce block." },
      { status: 403 }
    );
  }

  try {
    const body = await req.json();
    const cleared = await clearEmailBounceBlock(
      {
        email: String(body?.email ?? ""),
        reason: String(body?.reason ?? ""),
        familyId: body?.familyId ? String(body.familyId) : null,
      },
      user
    );
    return NextResponse.json({ cleared });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not clear bounce block." },
      { status: 400 }
    );
  }
}
