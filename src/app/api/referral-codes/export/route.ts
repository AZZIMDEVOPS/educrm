import { NextResponse } from "next/server";
import { requireApiPermission } from "@/server/auth/session";
import { exportReferralCodes } from "@/server/services/parent-import-service";

export async function GET() {
  try {
    const actor = await requireApiPermission("report.export_detailed");
    return new Response(new Uint8Array(await exportReferralCodes(actor)), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="mec-referral-codes.xlsx"',
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/referral-codes/export error:", err);
    return NextResponse.json({ error: "Could not export referral codes." }, { status: 500 });
  }
}
