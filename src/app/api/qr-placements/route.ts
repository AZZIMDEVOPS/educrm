import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission } from "@/server/auth/session";
import {
  createQrPlacement,
  listQrPlacements,
  QrPlacementError,
} from "@/server/services/qr-placement-service";

const createSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, "Say where the code will be, for example Banner, Ngong Road, Jan 2027.")
    .max(120, "Keep the name under 120 characters."),
  campaign: z.string().trim().max(120, "Keep the campaign under 120 characters.").optional(),
});

export async function GET() {
  try {
    const actor = await requireApiPermission("settings.sources_qr");
    return NextResponse.json({ placements: await listQrPlacements(actor) });
  } catch (err) {
    if (err instanceof Response) return err;
    console.error("GET /api/qr-placements error:", err);
    return NextResponse.json({ error: "Could not load QR codes." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const actor = await requireApiPermission("settings.sources_qr");
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Check the details and try again." },
        { status: 400 }
      );
    }
    const placement = await createQrPlacement(parsed.data, actor);
    return NextResponse.json({ placement }, { status: 201 });
  } catch (err) {
    if (err instanceof Response) return err;
    if (err instanceof QrPlacementError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("POST /api/qr-placements error:", err);
    return NextResponse.json({ error: "Could not create the QR code." }, { status: 500 });
  }
}
