import { NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import {
  canViewInquiriesOverview,
  getInquiriesOverviewData,
} from "@/server/services/inquiries-overview-service";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    if (!canViewInquiriesOverview(user.role)) {
      return NextResponse.json(
        { error: "You do not have permission to view Inquiries data." },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const data = await getInquiriesOverviewData(user, {
      period: searchParams.get("period") ?? undefined,
      section: searchParams.get("section") ?? undefined,
      channel: searchParams.get("channel") ?? undefined,
      q: searchParams.get("q") ?? undefined,
    });

    return NextResponse.json(data);
  } catch (err) {
    console.error("GET /api/enquiries/summary error:", err);
    return NextResponse.json(
      { error: "Failed to load inquiries summary." },
      { status: 500 }
    );
  }
}
