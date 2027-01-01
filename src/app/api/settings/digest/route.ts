import { NextRequest, NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import { getDigestOverview, previewWeeklyDigest } from "@/server/services/weekly-digest-service";

/** Recipients and last run; with ?preview=1, the digest as it would be sent now. */
export async function GET(req: NextRequest) {
  try {
    await requireApiPermission("settings.pipeline_templates_sla");
    if (req.nextUrl.searchParams.get("preview") === "1") {
      const { subject, html } = await previewWeeklyDigest();
      return NextResponse.json({ subject, html });
    }
    return NextResponse.json(await getDigestOverview());
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/settings/digest error:", err);
    return NextResponse.json({ error: "Could not load the Monday digest." }, { status: 500 });
  }
}
