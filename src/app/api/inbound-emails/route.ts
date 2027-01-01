import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import {
  getEmailsToSortCounts,
  listEmailsToSort,
  type SortTab,
} from "@/server/services/inbound-email-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  if (user.role !== "super_admin" && user.role !== "head_of_admissions") {
    return NextResponse.json(
      { error: "Only Super Admin and Head of Admissions can access Emails to sort." },
      { status: 403 }
    );
  }

  try {
    const rawTab = req.nextUrl.searchParams.get("tab") ?? "needs_matching";
    const tab: SortTab =
      rawTab === "filtered" || rawTab === "failed" ? rawTab : "needs_matching";
    const [items, counts] = await Promise.all([
      listEmailsToSort(tab, user),
      getEmailsToSortCounts(),
    ]);
    return NextResponse.json({ tab, items, counts });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error("GET /api/inbound-emails error:", err);
    return NextResponse.json({ error: "Could not load emails to sort." }, { status: 500 });
  }
}
