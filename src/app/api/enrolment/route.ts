import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import { getOverallEnrolmentData } from "@/server/services/enrolment-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  try {
    const data = await getOverallEnrolmentData(user, {
      year: sp.get("year") ?? undefined,
      intake: sp.get("intake") ?? undefined,
      section: sp.get("section") ?? undefined,
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("GET /api/enrolment error:", err);
    return NextResponse.json({ error: "Could not load enrolment data." }, { status: 500 });
  }
}
