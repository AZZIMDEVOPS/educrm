import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { hasCapability } from "@/server/auth/rbac";
import { getSchoolMediaFeed } from "@/server/services/school-media-feed";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const canView =
    hasCapability(user.role, "dashboard.view_all") ||
    hasCapability(user.role, "dashboard.view_own") ||
    hasCapability(user.role, "dashboard.view_source_campaign");

  if (!canView) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const forceRefresh = req.nextUrl.searchParams.get("refresh") === "1";
  const payload = await getSchoolMediaFeed({ forceRefresh });
  return NextResponse.json(payload);
}
