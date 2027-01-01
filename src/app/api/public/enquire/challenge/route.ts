import { NextRequest, NextResponse } from "next/server";
import { generateAltchaChallenge } from "@/server/security/altcha";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("challenge", ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please try again in a few minutes." },
      {
        status: 429,
        headers: { "Retry-After": String(rl.retryAfterSeconds) },
      }
    );
  }

  try {
    const challenge = await generateAltchaChallenge();
    return NextResponse.json(challenge, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      { error: "Verification service is temporarily unavailable." },
      { status: 500 }
    );
  }
}
