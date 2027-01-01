import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { getDashboardActivityFeed } from "@/server/services/dashboard-service";
import { ForbiddenError } from "@/server/services/family-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  const limit = Number(sp.get("limit") ?? 25);
  const offset = Number(sp.get("offset") ?? 0);

  try {
    const feed = await getDashboardActivityFeed(user, {
      intakeId: sp.get("intake") ?? undefined,
      sectionId: sp.get("section") ?? undefined,
      limit: Number.isFinite(limit) ? limit : 25,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return NextResponse.json(feed);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("GET /api/dashboard/activity error:", err);
    return NextResponse.json({ error: "Could not load activity feed." }, { status: 500 });
  }
}
