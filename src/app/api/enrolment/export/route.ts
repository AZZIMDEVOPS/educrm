import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  buildEnrolmentWorkbook,
  getOverallEnrolmentData,
} from "@/server/services/enrolment-service";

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
    const buffer = await buildEnrolmentWorkbook(data);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="mec-overall-school-enrolment.xlsx"',
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    return NextResponse.json({ error: "Could not export enrolment report." }, { status: 500 });
  }
}
