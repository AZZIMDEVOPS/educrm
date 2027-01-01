import { NextResponse } from "next/server";
import { getPublicEnquireMeta } from "@/server/services/public-enquire-service";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const meta = await getPublicEnquireMeta();
    return NextResponse.json(meta, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Could not load school sections and terms." },
      { status: 500 }
    );
  }
}
