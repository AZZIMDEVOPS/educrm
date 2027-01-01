import { NextRequest, NextResponse } from "next/server";
import { hasCapability } from "@/server/auth/rbac";
import { getSessionUser } from "@/server/auth/session";
import { ForbiddenError } from "@/server/services/family-service";
import { InvalidFilterError } from "@/server/services/pipeline-service";

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });

  const canExport =
    hasCapability(user.role, "report.export_detailed") ||
    hasCapability(user.role, "report.export_aggregate");
  if (!canExport) {
    return NextResponse.json(
      { error: "Your role does not have permission to export reports." },
      { status: 403 }
    );
  }

  const sp = req.nextUrl.searchParams;
  const format = sp.get("format");
  if (format !== "pdf" && format !== "xlsx") {
    return NextResponse.json(
      { error: "Choose format=pdf or format=xlsx." },
      { status: 400 }
    );
  }

  try {
    // Lazy-load export service (and exceljs/pdfkit) only after sign-in and role checks pass
    const { exportDashboardReport } = await import(
      "@/server/services/dashboard-export-service"
    );
    const { buffer, contentType, filename } = await exportDashboardReport(user, {
      format,
      intakeId: sp.get("intake") ?? undefined,
      sectionId: sp.get("section") ?? undefined,
    });

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    if (err instanceof InvalidFilterError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("GET /api/dashboard/export error:", err);
    return NextResponse.json(
      { error: "The export could not be made. Please try again." },
      { status: 500 }
    );
  }
}
