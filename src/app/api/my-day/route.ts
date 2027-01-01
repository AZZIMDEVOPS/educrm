import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import { getMyDayData } from "@/server/services/my-day-service";
import { InvalidFilterError } from "@/server/services/pipeline-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const sp = req.nextUrl.searchParams;
  try {
    const data = await getMyDayData(user, {
      ownerId: sp.get("owner") ?? undefined,
      q: sp.get("q") ?? undefined,
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof InvalidFilterError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    const msg = err instanceof Error ? err.message : "Could not load My day.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
