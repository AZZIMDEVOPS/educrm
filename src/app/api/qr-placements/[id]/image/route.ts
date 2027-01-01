import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { QrPlacementError, renderQrPlacementImage } from "@/server/services/qr-placement-service";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    await requireApiPermission("settings.sources_qr");
    const id = z.string().uuid().safeParse((await context.params).id);
    if (!id.success) return NextResponse.json({ error: "QR code not found." }, { status: 404 });

    const format = request.nextUrl.searchParams.get("format") === "svg" ? "svg" : "png";
    const download = request.nextUrl.searchParams.get("download") === "1";
    const image = await renderQrPlacementImage(id.data, format);
    return new Response(image.body, {
      headers: {
        "Content-Type": image.contentType,
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${image.filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof QrPlacementError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("GET /api/qr-placements/[id]/image error:", err);
    return NextResponse.json({ error: "Could not draw the QR code." }, { status: 500 });
  }
}
