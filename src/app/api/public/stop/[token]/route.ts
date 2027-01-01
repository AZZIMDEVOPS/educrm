import { NextRequest, NextResponse } from "next/server";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import { confirmStopByToken } from "@/server/services/message-service";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("stop", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  const { token } = await context.params;
  await confirmStopByToken(token);
  // Always return a neutral confirmation so unknown links reveal nothing (Item 10)
  return NextResponse.json({ ok: true });
}
