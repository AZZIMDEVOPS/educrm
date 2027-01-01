import { NextRequest, NextResponse } from "next/server";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import {
  captureSmLead,
  SmLeadValidationError,
  verifySocialWebhookSecret,
} from "@/server/services/sm-leads-service";

/** Supports Meta (Facebook / Instagram) Lead Ads webhook verification handshake. */
export async function GET(req: NextRequest) {
  const mode = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");
  const expected = process.env.SOCIAL_WEBHOOK_SECRET?.trim() || "mec-social-verify";

  if (mode === "subscribe" && token === expected && challenge) {
    return new NextResponse(challenge, { status: 200 });
  }
  return NextResponse.json({
    endpoint: "/api/webhooks/social",
    supportedPlatforms: ["facebook", "instagram", "tiktok", "linkedin", "youtube", "whatsapp"],
    status: "ready",
  });
}

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Live webhook endpoint for connected MEC social media lead forms (Facebook, Instagram, TikTok, LinkedIn, Zapier/Make).
 */
export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("social_webhook", ip);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
  }

  const secretHeader =
    req.headers.get("x-mec-webhook-secret") ?? req.headers.get("authorization");
  if (!verifySocialWebhookSecret(secretHeader)) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }

  const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  try {
    // Support both flat lead payloads and Meta field_data arrays
    const flat: Record<string, unknown> = { ...raw };
    if (Array.isArray(raw.field_data)) {
      for (const f of raw.field_data as Array<{ name?: string; values?: string[] }>) {
        if (f?.name && Array.isArray(f.values) && f.values[0]) {
          flat[f.name] = f.values[0];
        }
      }
    }

    const platform = pickString(flat, ["platform", "source", "channel", "network"]) ?? "facebook";
    const fullName =
      pickString(flat, ["fullName", "full_name", "name", "parentName", "senderName", "authorName"]) ??
      "Social Media Lead";
    const phone = pickString(flat, ["phone", "phone_number", "phoneNumber", "mobile", "whatsapp"]);
    const email = pickString(flat, ["email", "email_address", "parentEmail"]);
    const campaignOrAccount =
      pickString(flat, ["campaignOrAccount", "campaign", "campaign_name", "ad_name", "account", "pageName", "handle"]) ??
      undefined;
    const interestedClass = pickString(flat, [
      "interestedClass",
      "interested_class",
      "grade",
      "class",
      "admissionLevel",
      "program",
    ]);
    const enquiryMessage =
      pickString(flat, ["enquiryMessage", "message", "comment", "notes", "text", "question"]) ?? "";
    const externalId = pickString(flat, ["externalId", "leadgen_id", "lead_id", "id"]);
    const sourceUrl = pickString(flat, ["sourceUrl", "permalink", "url"]);

    const created = await captureSmLead({
      platform,
      campaignOrAccount,
      externalId,
      fullName,
      phone,
      email,
      interestedClass,
      enquiryMessage,
      sourceUrl,
      rawPayload: raw,
    });

    return NextResponse.json({ ok: true, ...created }, { status: 201 });
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("POST /api/webhooks/social error:", err);
    return NextResponse.json({ error: "Failed to capture social lead." }, { status: 500 });
  }
}
