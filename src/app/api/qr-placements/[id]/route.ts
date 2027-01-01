import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import { QrPlacementError, setQrPlacementActive } from "@/server/services/qr-placement-service";

const idSchema = z.string().uuid();
const patchSchema = z.object({ isActive: z.boolean() });

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireApiPermission("settings.sources_qr");
    const id = idSchema.safeParse((await context.params).id);
    const body = patchSchema.safeParse(await request.json().catch(() => null));
    if (!id.success || !body.success) {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
    await setQrPlacementActive(id.data, body.data.isActive, actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof QrPlacementError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("PATCH /api/qr-placements/[id] error:", err);
    return NextResponse.json({ error: "Could not update the QR code." }, { status: 500 });
  }
}
