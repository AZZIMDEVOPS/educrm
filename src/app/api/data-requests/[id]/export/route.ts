import { NextRequest } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { dataRequestErrorResponse } from "../../errors";

const idSchema = z.string().uuid("Data request not found.");
const formatSchema = z.enum(["zip", "pdf", "json"], { message: "Choose zip, pdf or json." });

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireApiPermission("dpa.manage");
    const id = idSchema.parse((await context.params).id);
    const format = formatSchema.parse(request.nextUrl.searchParams.get("format") ?? "zip");
    const { exportFamilyData } = await import("@/server/services/family-export-service");
    const file = await exportFamilyData(id, format, actor);
    return new Response(new Uint8Array(file.buffer), {
      headers: {
        "Content-Type": file.contentType,
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return dataRequestErrorResponse(err, "The download could not be made. Please try again.");
  }
}
