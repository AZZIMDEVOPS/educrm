import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import { searchRequestFamilies } from "@/server/services/data-request-service";
import { dataRequestErrorResponse } from "../errors";

export async function GET(request: NextRequest) {
  try {
    const actor = await requireApiPermission("dpa.manage");
    const families = await searchRequestFamilies(request.nextUrl.searchParams.get("q") ?? "", actor);
    return NextResponse.json({ families });
  } catch (err) {
    return dataRequestErrorResponse(err, "Could not search families.");
  }
}
