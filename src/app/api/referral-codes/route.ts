import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import { listReferralCodes } from "@/server/services/parent-import-service";

export async function GET(request: NextRequest) {
  try {
    await requireApiPermission("family.view_all");
    const q = request.nextUrl.searchParams.get("q")?.slice(0, 120);
    return NextResponse.json(await listReferralCodes({ q }));
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/referral-codes error:", err);
    return NextResponse.json({ error: "Could not load referral codes." }, { status: 500 });
  }
}
