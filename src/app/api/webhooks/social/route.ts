import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { socialConnections } from "@/db/schema";
import { decryptString } from "@/server/crypto/file-crypto";
import { checkPublicRateLimit, getRealClientIp } from "@/server/security/rate-limit";
import {
  captureSmLead,
  SmLeadValidationError,
  verifySocialWebhookSecret,
} from "@/server/services/sm-leads-service";

/**
 * Supports Meta (Instagram @moieducentre & Facebook) Webhook verification handshake.
 * Configure Callback URL: https://educrm-snowy.vercel.app/api/webhooks/social
 * Verify Token: SOCIAL_WEBHOOK_SECRET
 */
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
    instagramAccount: "https://www.instagram.com/moieducentre/",
    supportedPlatforms: ["instagram", "facebook", "tiktok", "linkedin", "youtube", "whatsapp"],
    supportedMetaEvents: [
      "instagram.comments",
      "instagram.messages",
      "page.leadgen",
      "flat_json_or_zapier",
    ],
    webhookSecretConfigured: Boolean(process.env.SOCIAL_WEBHOOK_SECRET?.trim()),
    metaAppSecretConfigured: Boolean(process.env.META_APP_SECRET?.trim()),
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

function verifyMetaHubSignature(rawBody: string, signatureHeader: string | null): boolean {
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appSecret || !signatureHeader) return false;
  const clean = signatureHeader.trim();
  if (!clean.startsWith("sha256=")) return false;
  const expected =
    "sha256=" + crypto.createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(clean);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Extracts Kenyan mobile numbers, email addresses, and grade mentions from free-text comments/DMs. */
function extractHintsFromText(text: string): {
  phone: string | null;
  email: string | null;
  interestedClass: string | null;
} {
  const phoneMatch = text.match(/(?:\+?254[\s-]?|0)(?:7\d{2}|1\d{2})[\s-]?\d{3}[\s-]?\d{3}/);
  const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const gradeMatch = text.match(
    /\b(cambridge\s+year\s*[1-6]|year\s*[1-6]|grade\s*(?:1[0-2]|[1-9])|pp[12]|playgroup|reception|kindergarten|pre-?school|junior\s+school|senior\s+school|high\s+school|cambridge)\b/i
  );

  let interestedClass = gradeMatch ? gradeMatch[0].replace(/\s+/g, " ").trim() : null;
  if (interestedClass && /^year\s*[1-6]$/i.test(interestedClass)) {
    interestedClass = `Cambridge ${interestedClass.replace(/^year\s*/i, "Year ")}`;
  }

  return {
    phone: phoneMatch ? phoneMatch[0].replace(/[\s-]/g, "") : null,
    email: emailMatch ? emailMatch[0].toLowerCase() : null,
    interestedClass,
  };
}

/** Fetches full Lead Ads field_data from Meta Graph API when a `leadgen` webhook event fires. */
async function fetchMetaLeadDetails(leadgenId: string): Promise<{
  fullName?: string;
  phone?: string;
  email?: string;
  interestedClass?: string;
  message?: string;
  platform?: "instagram" | "facebook";
} | null> {
  const [fbConn] = await db
    .select({ tokenEncrypted: socialConnections.tokenEncrypted })
    .from(socialConnections)
    .where(eq(socialConnections.platform, "facebook"))
    .limit(1);
  const [igConn] = await db
    .select({ tokenEncrypted: socialConnections.tokenEncrypted })
    .from(socialConnections)
    .where(eq(socialConnections.platform, "instagram"))
    .limit(1);
  const packed = igConn?.tokenEncrypted ?? fbConn?.tokenEncrypted;
  if (!packed) return null;

  try {
    const token = decryptString(packed);
    const url = new URL(`https://graph.facebook.com/v25.0/${encodeURIComponent(leadgenId)}`);
    url.searchParams.set("fields", "id,created_time,field_data,platform,campaign_name,ad_name");
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      platform?: string;
      campaign_name?: string;
      field_data?: Array<{ name?: string; values?: string[] }>;
    };
    const fields = new Map<string, string>();
    const lines: string[] = [];
    for (const f of body.field_data ?? []) {
      const k = (f.name ?? "").toLowerCase();
      const v = (f.values ?? []).join(", ").trim();
      if (k && v) {
        fields.set(k, v);
        lines.push(`${k.replace(/_/g, " ")}: ${v}`);
      }
    }
    const find = (re: RegExp) => {
      for (const [k, v] of fields.entries()) {
        if (re.test(k)) return v;
      }
      return undefined;
    };
    return {
      fullName:
        find(/full_?name|^name$/) ??
        ([find(/first_?name/), find(/last_?name/)].filter(Boolean).join(" ") || undefined),
      phone: find(/phone|mobile|whatsapp/),
      email: find(/email/),
      interestedClass: find(/grade|class|year|level|section|program|cambridge/),
      message: lines.join("\n") || undefined,
      platform: body.platform === "ig" || body.platform === "instagram" ? "instagram" : "facebook",
    };
  } catch {
    return null;
  }
}

/**
 * Live webhook endpoint for:
 * 1. Official Meta Instagram (@moieducentre) Webhooks: comments, direct messages & Lead Ads
 * 2. Connected Facebook, TikTok, LinkedIn, Zapier / Make / ManyChat lead forms
 */
export async function POST(req: NextRequest) {
  const ip = getRealClientIp(req);
  const rl = checkPublicRateLimit("social_webhook", ip);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429 });
  }

  const rawBody = await req.text();
  const hubSig = req.headers.get("x-hub-signature-256");
  const secretHeader =
    req.headers.get("x-mec-webhook-secret") ?? req.headers.get("authorization");

  const validMetaSig = verifyMetaHubSignature(rawBody, hubSig);
  const validSecret = verifySocialWebhookSecret(secretHeader);
  if (!validMetaSig && !validSecret) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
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
    // 1. Official Meta Graph Webhook Envelope (`object: "instagram" | "page"`, `entry: [...]`)
    if (
      (raw.object === "instagram" || raw.object === "page") &&
      Array.isArray(raw.entry)
    ) {
      const captured: Array<{ id: string; leadCode: string; isDuplicate: boolean }> = [];

      for (const entry of raw.entry as Array<Record<string, unknown>>) {
        const entryAccountId = typeof entry.id === "string" ? entry.id : "";

        // 1a. Instagram Comments & Page Lead Ads (`changes[]`)
        if (Array.isArray(entry.changes)) {
          for (const change of entry.changes as Array<Record<string, unknown>>) {
            const field = String(change.field ?? "");
            const val = (change.value ?? {}) as Record<string, unknown>;

            if (raw.object === "instagram" && (field === "comments" || field === "live_comments")) {
              const from = (val.from ?? {}) as Record<string, unknown>;
              const fromId = typeof from.id === "string" ? from.id : "";
              // Ignore comments made by the school's own @moieducentre account
              if (fromId && entryAccountId && fromId === entryAccountId) continue;

              const text = String(val.text ?? "").trim();
              if (!text) continue;
              const username =
                typeof from.username === "string" && from.username.trim()
                  ? `@${from.username.replace(/^@/, "")}`
                  : "Instagram User";
              const hints = extractHintsFromText(text);
              const res = await captureSmLead({
                platform: "instagram",
                campaignOrAccount: "@moieducentre · Comment",
                externalId: typeof val.id === "string" ? `ig_comment_${val.id}` : null,
                fullName: username,
                phone: hints.phone,
                email: hints.email,
                interestedClass: hints.interestedClass,
                enquiryMessage: text,
                sourceUrl: "https://www.instagram.com/moieducentre/",
                rawPayload: change,
              });
              captured.push(res);
            } else if (field === "leadgen" && typeof val.leadgen_id === "string") {
              const details = await fetchMetaLeadDetails(val.leadgen_id);
              const platform = details?.platform ?? (raw.object === "instagram" ? "instagram" : "facebook");
              const res = await captureSmLead({
                platform,
                campaignOrAccount:
                  platform === "instagram"
                    ? "@moieducentre · Instagram Lead Ad"
                    : "Moi Educational Centre · Meta Lead Ad",
                externalId: `meta_lead_${val.leadgen_id}`,
                fullName: details?.fullName || "Meta Lead Ad Enquiry",
                phone: details?.phone ?? null,
                email: details?.email ?? null,
                interestedClass: details?.interestedClass ?? null,
                enquiryMessage:
                  details?.message ??
                  `Meta Lead Ad received (leadgen_id: ${val.leadgen_id}). Connect Meta Page token in SM Leads to auto-expand form answers.`,
                sourceUrl:
                  platform === "instagram"
                    ? "https://www.instagram.com/moieducentre/"
                    : "https://www.facebook.com/moieducationalcentre/",
                rawPayload: change,
              });
              captured.push(res);
            }
          }
        }

        // 1b. Instagram Direct Messages (`messaging[]`)
        if (Array.isArray(entry.messaging)) {
          for (const evt of entry.messaging as Array<Record<string, unknown>>) {
            const msg = (evt.message ?? {}) as Record<string, unknown>;
            if (msg.is_echo === true) continue;
            const text = typeof msg.text === "string" ? msg.text.trim() : "";
            if (!text) continue;

            const sender = (evt.sender ?? {}) as Record<string, unknown>;
            const senderId = typeof sender.id === "string" ? sender.id : "";
            if (senderId && entryAccountId && senderId === entryAccountId) continue;

            const hints = extractHintsFromText(text);
            const res = await captureSmLead({
              platform: raw.object === "instagram" ? "instagram" : "facebook",
              campaignOrAccount:
                raw.object === "instagram"
                  ? "@moieducentre · Direct Message"
                  : "Moi Educational Centre · Messenger",
              externalId: typeof msg.mid === "string" ? `ig_dm_${msg.mid}` : null,
              fullName: senderId ? `IG User (${senderId.slice(-6)})` : "Instagram DM",
              phone: hints.phone,
              email: hints.email,
              interestedClass: hints.interestedClass,
              enquiryMessage: text,
              sourceUrl: "https://www.instagram.com/moieducentre/",
              rawPayload: evt,
            });
            captured.push(res);
          }
        }
      }

      return NextResponse.json({ ok: true, count: captured.length, captured }, { status: 201 });
    }

    // 2. Flat lead payload or Meta `field_data` array (Zapier / Make / ManyChat / Custom)
    const flat: Record<string, unknown> = { ...raw };
    if (Array.isArray(raw.field_data)) {
      for (const f of raw.field_data as Array<{ name?: string; values?: string[] }>) {
        if (f?.name && Array.isArray(f.values) && f.values[0]) {
          flat[f.name] = f.values[0];
        }
      }
    }

    const platform = pickString(flat, ["platform", "source", "channel", "network"]) ?? "instagram";
    const fullName =
      pickString(flat, ["fullName", "full_name", "name", "parentName", "senderName", "authorName", "username"]) ??
      "Social Media Lead";
    const enquiryMessage =
      pickString(flat, ["enquiryMessage", "message", "comment", "notes", "text", "question"]) ?? "";
    const hints = extractHintsFromText(enquiryMessage);
    const phone =
      pickString(flat, ["phone", "phone_number", "phoneNumber", "mobile", "whatsapp"]) ??
      hints.phone;
    const email =
      pickString(flat, ["email", "email_address", "parentEmail"]) ?? hints.email;
    const campaignOrAccount =
      pickString(flat, ["campaignOrAccount", "campaign", "campaign_name", "ad_name", "account", "pageName", "handle"]) ??
      (platform.toLowerCase().includes("ig") || platform.toLowerCase().includes("insta")
        ? "@moieducentre"
        : undefined);
    const interestedClass =
      pickString(flat, [
        "interestedClass",
        "interested_class",
        "grade",
        "class",
        "admissionLevel",
        "program",
      ]) ?? hints.interestedClass;
    const externalId = pickString(flat, ["externalId", "leadgen_id", "lead_id", "id"]);
    const sourceUrl =
      pickString(flat, ["sourceUrl", "permalink", "url"]) ??
      (platform.toLowerCase().includes("ig") || platform.toLowerCase().includes("insta")
        ? "https://www.instagram.com/moieducentre/"
        : null);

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
