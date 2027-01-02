import { NextRequest, NextResponse } from "next/server";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import {
  computeLinkedInChallengeResponse,
  fetchAndCaptureLinkedInLeadByUrn,
  MEC_LINKEDIN_ORG_ID,
  MEC_LINKEDIN_URL,
  resolveLinkedInSigningSecret,
  verifyLinkedInSignature,
} from "@/server/services/linkedin-leads-service";
import {
  captureSmLead,
  SmLeadValidationError,
  verifySocialWebhookSecret,
} from "@/server/services/sm-leads-service";

/**
 * Official LinkedIn Marketing API Webhook Validation Handshake (GET ?challengeCode=...)
 * Returns `{ challengeCode, challengeResponse: HMAC_SHA256(challengeCode, clientSecret) }`.
 */
export async function GET(req: NextRequest) {
  const challengeCode = req.nextUrl.searchParams.get("challengeCode");
  const secret = await resolveLinkedInSigningSecret();

  if (challengeCode) {
    if (!secret) {
      return NextResponse.json(
        { error: "LinkedIn Client Secret / Webhook Secret is not configured." },
        { status: 500 }
      );
    }
    const challengeResponse = computeLinkedInChallengeResponse(challengeCode, secret);
    return NextResponse.json({ challengeCode, challengeResponse }, { status: 200 });
  }

  return NextResponse.json({
    endpoint: "/api/webhooks/linkedin",
    linkedinPage: MEC_LINKEDIN_URL,
    organizationId: MEC_LINKEDIN_ORG_ID,
    supports: [
      "LinkedIn Marketing API Lead Sync challengeCode verification (GET)",
      "LinkedIn LEAD_ACTION webhooks with X-LI-Signature HMAC-SHA256 (POST)",
      "Zapier / Make / LinkedIn Lead Gen Form flat JSON payloads (POST)",
    ],
    signingSecretConfigured: Boolean(secret),
    status: "ready",
  });
}

function pickStr(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Receives real-time LinkedIn Lead Gen Form notifications (`LEAD_ACTION`)
 * as well as Zapier / Make / direct LinkedIn lead payloads.
 */
export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("social_webhook", ip);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
  }

  const rawBody = await req.text();
  const liSig = req.headers.get("x-li-signature");
  const secretHeader =
    req.headers.get("x-mec-webhook-secret") ?? req.headers.get("authorization");

  const signingSecret = await resolveLinkedInSigningSecret();
  const validLiSig = verifyLinkedInSignature(rawBody, liSig, signingSecret);
  const validSecret = verifySocialWebhookSecret(secretHeader);

  if (!validLiSig && !validSecret) {
    return NextResponse.json({ error: "Invalid LinkedIn webhook signature." }, { status: 401 });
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

  try {
    // 1. Official LinkedIn Lead Sync `LEAD_ACTION` event
    const leadUrn =
      pickStr(raw, ["leadGenFormResponse", "leadFormResponse"]) ??
      (raw.event && typeof raw.event === "object"
        ? pickStr(raw.event as Record<string, unknown>, ["leadGenFormResponse", "leadFormResponse"])
        : null);

    if (leadUrn) {
      const fetched = await fetchAndCaptureLinkedInLeadByUrn(leadUrn);
      if (fetched) {
        return NextResponse.json({ ok: true, mode: "linkedin_api_expanded", ...fetched }, { status: 201 });
      }
      // Retain cleanly even if OAuth token hasn't been added yet
      const fallback = await captureSmLead({
        platform: "linkedin",
        campaignOrAccount: "Moi Educational Centre · LinkedIn Lead Gen Form",
        externalId: `li_lead_${leadUrn}`,
        fullName: "LinkedIn Lead Form Submission",
        enquiryMessage: `LinkedIn LEAD_ACTION received (${leadUrn}). Connect LinkedIn OAuth Access Token in SM Leads to auto-expand respondent answers.`,
        sourceUrl: MEC_LINKEDIN_URL,
        rawPayload: raw,
      });
      return NextResponse.json({ ok: true, mode: "linkedin_urn_retained", ...fallback }, { status: 201 });
    }

    // 2. Flat LinkedIn Lead Gen payload (Zapier / Make / LinkedIn Form Bridge)
    const firstName = pickStr(raw, ["firstName", "first_name"]);
    const lastName = pickStr(raw, ["lastName", "last_name"]);
    const fullName =
      pickStr(raw, ["fullName", "full_name", "name", "parentName", "senderName"]) ??
      ([firstName, lastName].filter(Boolean).join(" ") || "LinkedIn Lead");

    const phone = pickStr(raw, ["phone", "phoneNumber", "phone_number", "mobile"]);
    const email = pickStr(raw, ["email", "emailAddress", "email_address", "workEmail"]);
    const company = pickStr(raw, ["company", "companyName", "organization"]);
    const jobTitle = pickStr(raw, ["jobTitle", "job_title", "title", "role"]);
    const interestedClass = pickStr(raw, [
      "interestedClass",
      "interested_class",
      "grade",
      "class",
      "program",
      "level",
    ]);
    const campaignOrAccount =
      pickStr(raw, ["campaignOrAccount", "campaign", "campaignName", "formName", "account"]) ??
      "Moi Educational Centre · LinkedIn";
    const externalId = pickStr(raw, ["externalId", "leadId", "lead_id", "id"]);
    const sourceUrl = pickStr(raw, ["sourceUrl", "linkedinProfileUrl", "profileUrl", "url"]) ?? MEC_LINKEDIN_URL;

    const msgLines = [
      jobTitle && company ? `${jobTitle} at ${company}` : jobTitle || company || null,
      pickStr(raw, ["enquiryMessage", "message", "notes", "comments", "question"]),
    ].filter(Boolean);

    const created = await captureSmLead({
      platform: "linkedin",
      campaignOrAccount,
      externalId,
      fullName,
      phone,
      email,
      interestedClass,
      enquiryMessage: msgLines.join("\n") || "LinkedIn enquiry",
      sourceUrl,
      rawPayload: raw,
    });

    return NextResponse.json({ ok: true, ...created }, { status: 201 });
  } catch (err) {
    if (err instanceof SmLeadValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    console.error("POST /api/webhooks/linkedin error:", err);
    return NextResponse.json({ error: "Failed to capture LinkedIn lead." }, { status: 500 });
  }
}
