import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { getDashboardData } from "@/server/services/dashboard-service";
import { ForbiddenError } from "@/server/services/family-service";
import { InvalidFilterError } from "@/server/services/pipeline-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  try {
    const data = await getDashboardData(user, {
      intakeId: sp.get("intake") ?? undefined,
      sectionId: sp.get("section") ?? undefined,
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof InvalidFilterError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("GET /api/dashboard error:", err);
    return NextResponse.json({ error: "Could not load dashboard." }, { status: 500 });
  }
}
