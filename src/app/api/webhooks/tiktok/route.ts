import { NextRequest, NextResponse } from "next/server";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import {
  SmLeadValidationError,
  verifySocialWebhookSecret,
} from "@/server/services/sm-leads-service";
import {
  captureTikTokWebhookPayload,
  MEC_TIKTOK_HANDLE,
  MEC_TIKTOK_URL,
  resolveTikTokSigningSecret,
  verifyTikTokSignature,
} from "@/server/services/tiktok-leads-service";

/**
 * TikTok Lead Generation Webhook Readiness & Challenge Probe (GET)
 */
export async function GET(req: NextRequest) {
  const challenge =
    req.nextUrl.searchParams.get("challenge") ?? req.nextUrl.searchParams.get("hub.challenge");
  const secret = await resolveTikTokSigningSecret();

  if (challenge) {
    return NextResponse.json({ challenge }, { status: 200 });
  }

  return NextResponse.json({
    endpoint: "/api/webhooks/tiktok",
    tiktokHandle: MEC_TIKTOK_HANDLE,
    tiktokUrl: MEC_TIKTOK_URL,
    supports: [
      "Official TikTok Lead Generation Webhooks (TikTok-Signature HMAC-SHA256)",
      "TikTok Instant Form field_data & entry[].changes[] payloads",
      "Zapier / Make / TikTok Business Center CRM relays (X-MEC-Webhook-Secret)",
    ],
    signingSecretConfigured: Boolean(secret),
    status: "ready",
  });
}

/**
 * Receives real-time TikTok Instant Form leads & Zapier/Make TikTok relays (POST)
 */
export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("social_webhook", ip);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
  }

  const rawBody = await req.text();
  const tiktokSig =
    req.headers.get("tiktok-signature") ?? req.headers.get("x-tiktok-signature");
  const secretHeader =
    req.headers.get("x-mec-webhook-secret") ?? req.headers.get("authorization");

  const signingSecret = await resolveTikTokSigningSecret();
  const validTikTokSig = verifyTikTokSignature(rawBody, tiktokSig, signingSecret);
  const validSecret = verifySocialWebhookSecret(secretHeader);

  if (!validTikTokSig && !validSecret) {
    return NextResponse.json({ error: "Invalid TikTok webhook signature." }, { status: 401 });
  }

  let raw: Record<string, unknown> | null = null;
  try {
    raw = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  // TikTok JSON webhook verification ping (`{ challenge: "..." }` or `{ event: "test" }`)
  if (typeof raw.challenge === "string" && raw.challenge.trim()) {
    return NextResponse.json({ challenge: raw.challenge.trim() }, { status: 200 });
  }

  try {
    const created = await captureTikTokWebhookPayload(raw);
    return NextResponse.json({ ok: true, ...created }, { status: 201 });
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("POST /api/webhooks/tiktok error:", err);
    return NextResponse.json({ error: "Failed to capture TikTok lead." }, { status: 500 });
  }
}
