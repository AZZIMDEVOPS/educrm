import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { socialConnections } from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import { decryptString, encryptString } from "@/server/crypto/file-crypto";
import { logAudit } from "./audit-service";
import { ForbiddenError } from "./family-service";
import { captureSmLead } from "./sm-leads-service";

export const MEC_TIKTOK_HANDLE = "@moieducentre";
export const MEC_TIKTOK_URL = "https://www.tiktok.com/@moieducentre";
export const TIKTOK_ADS_MANAGER_URL = "https://ads.tiktok.com/i18n/tools/leads";
export const TIKTOK_BUSINESS_CENTER_URL = "https://business.tiktok.com/";

const TIKTOK_API_BASE = "https://business-api.tiktok.com/open_api/v1.3";

function assertCanConfigureTikTok(actor: SessionUser) {
  if (
    actor.role !== "super_admin" &&
    actor.role !== "head_of_admissions" &&
    actor.role !== "marketing"
  ) {
    throw new ForbiddenError(
      "Only Super Admin, Admin, or Communications/ICT Officer can configure TikTok."
    );
  }
}

export interface TikTokConnectionView {
  enabled: boolean;
  pageName: string | null;
  advertiserId: string | null;
  appId: string | null;
  hasToken: boolean;
  hasAppSecret: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
}

export async function getTikTokConnectionRow() {
  const [row] = await db
    .select()
    .from(socialConnections)
    .where(eq(socialConnections.platform, "tiktok"))
    .limit(1);
  return row ?? null;
}

export async function getTikTokConnectionView(): Promise<TikTokConnectionView> {
  const row = await getTikTokConnectionRow();
  return {
    enabled: row?.enabled ?? false,
    pageName: row?.pageName ?? null,
    advertiserId: row?.accountId ?? null,
    appId: row?.clientId ?? null,
    hasToken: Boolean(row?.tokenEncrypted),
    hasAppSecret: Boolean(row?.clientSecretEncrypted),
    lastSuccessAt: row?.lastSuccessAt ? row.lastSuccessAt.toISOString() : null,
    lastError: row?.lastError ?? null,
  };
}

export async function resolveTikTokSigningSecret(): Promise<string | null> {
  const envSecret = process.env.TIKTOK_APP_SECRET?.trim();
  if (envSecret) return envSecret;

  const row = await getTikTokConnectionRow();
  if (row?.clientSecretEncrypted) {
    try {
      return decryptString(row.clientSecretEncrypted);
    } catch {
      // Fall through to shared social webhook secret
    }
  }
  return process.env.SOCIAL_WEBHOOK_SECRET?.trim() || null;
}

/**
 * Verifies official TikTok Webhook signatures:
 * - `TikTok-Signature: t=<unix_ts>,s=<hex_hmac_sha256>` over `${t}.${rawBody}`
 * - Or direct HMAC-SHA256 hex in `X-TikTok-Signature` / `TikTok-Signature` over `rawBody`
 */
export function verifyTikTokSignature(
  rawBody: string,
  signatureHeader: string | null,
  secret: string | null
): boolean {
  if (!signatureHeader || !secret) return false;
  const clean = signatureHeader.trim();

  // Official TikTok structured format: `t=1700000000,s=<hex>`
  const tMatch = clean.match(/(?:^|,)\s*t=([^,\s]+)/i);
  const sMatch = clean.match(/(?:^|,)\s*s=([a-f0-9]+)/i);
  if (tMatch && sMatch) {
    const ts = tMatch[1];
    const sigHex = sMatch[1].toLowerCase();
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${ts}.${rawBody}`, "utf8")
      .digest("hex");
    const a = Buffer.from(sigHex);
    const b = Buffer.from(expected);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }

  // Raw HMAC-SHA256 hex fallback (`sha256=<hex>` or `<hex>`)
  const rawHex = clean.replace(/^sha256=/i, "").toLowerCase();
  const expectedRaw = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex");
  const a2 = Buffer.from(rawHex);
  const b2 = Buffer.from(expectedRaw);
  return a2.length === b2.length && crypto.timingSafeEqual(a2, b2);
}

export interface DiscoveredTikTokAdvertiser {
  advertiserId: string;
  advertiserName: string;
}

/**
 * Discovers TikTok Advertiser / Lead Gen accounts accessible by the Marketing API Access Token.
 */
export async function discoverTikTokAdvertisers(input: {
  accessToken: string;
  appId?: string;
  appSecret?: string;
}): Promise<DiscoveredTikTokAdvertiser[]> {
  const token = input.accessToken.trim();
  if (!token) throw new Error("Paste your TikTok Marketing API Access Token first.");

  const row = await getTikTokConnectionRow();
  const effectiveAppId = input.appId?.trim() || row?.clientId || process.env.TIKTOK_APP_ID?.trim();
  const effectiveSecret =
    input.appSecret?.trim() ||
    (row?.clientSecretEncrypted ? decryptString(row.clientSecretEncrypted) : undefined) ||
    process.env.TIKTOK_APP_SECRET?.trim();

  if (!effectiveAppId || !effectiveSecret) {
    throw new Error(
      "Enter both your TikTok App ID and App Secret alongside the Access Token to auto-detect Advertiser IDs (or paste your numeric Advertiser ID directly)."
    );
  }

  const url = `${TIKTOK_API_BASE}/oauth2/advertiser/get/?app_id=${encodeURIComponent(
    effectiveAppId
  )}&secret=${encodeURIComponent(effectiveSecret)}`;

  const res = await fetch(url, {
    headers: { "Access-Token": token, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => null)) as {
    code?: number;
    message?: string;
    data?: { list?: Array<{ advertiser_id?: string | number; advertiser_name?: string }> };
  } | null;

  if (!res.ok || !json || (typeof json.code === "number" && json.code !== 0)) {
    throw new Error(
      json?.message || `TikTok API returned HTTP ${res.status}. Verify your App ID, App Secret, and Access Token.`
    );
  }

  return (json.data?.list ?? [])
    .filter((item) => item.advertiser_id)
    .map((item) => ({
      advertiserId: String(item.advertiser_id),
      advertiserName: item.advertiser_name || `TikTok Advertiser ${item.advertiser_id}`,
    }));
}

export async function connectTikTokAccount(
  input: {
    advertiserId?: string;
    accessToken?: string;
    appId?: string;
    appSecret?: string;
    pageName?: string;
  },
  actor: SessionUser
): Promise<TikTokConnectionView> {
  assertCanConfigureTikTok(actor);

  const before = await getTikTokConnectionRow();
  const cleanAdvId = input.advertiserId?.trim() || before?.accountId || "";
  const cleanToken = input.accessToken?.trim();
  const cleanAppId = input.appId?.trim();
  const cleanSecret = input.appSecret?.trim();
  const effectiveToken =
    cleanToken || (before?.tokenEncrypted ? decryptString(before.tokenEncrypted) : "");

  if (!effectiveToken && !cleanSecret) {
    throw new Error(
      "Paste your TikTok Marketing API Access Token (or TikTok App Secret for webhook signature verification)."
    );
  }

  if (cleanAdvId && !/^\d{3,25}$/.test(cleanAdvId)) {
    throw new Error("TikTok Advertiser ID must be numeric (find it in TikTok Ads Manager).");
  }

  let resolvedName = input.pageName?.trim() || before?.pageName || `Moi Educational Centre (${MEC_TIKTOK_HANDLE})`;
  let isApiEnabled = before?.enabled ?? false;

  if (effectiveToken) {
    if (!cleanAdvId) {
      throw new Error(
        "Enter your numeric TikTok Advertiser ID to connect with an Access Token (or click Auto-Detect)."
      );
    }
    const infoUrl = `${TIKTOK_API_BASE}/advertiser/info/?advertiser_ids=${encodeURIComponent(
      JSON.stringify([cleanAdvId])
    )}`;
    const infoRes = await fetch(infoUrl, {
      headers: { "Access-Token": effectiveToken, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
    const infoBody = (await infoRes.json().catch(() => null)) as {
      code?: number;
      message?: string;
      data?: { list?: Array<{ name?: string; company?: string }> };
    } | null;

    if (!infoRes.ok || !infoBody || (typeof infoBody.code === "number" && infoBody.code !== 0)) {
      throw new Error(
        `TikTok token could not be verified: ${infoBody?.message ?? `HTTP ${infoRes.status}`}`
      );
    }
    const first = infoBody.data?.list?.[0];
    if (first?.name) resolvedName = first.name;
    isApiEnabled = true;
  }

  const now = new Date();
  const updateData = {
    accountId: cleanAdvId || null,
    pageName: resolvedName,
    enabled: isApiEnabled,
    clientId: cleanAppId || before?.clientId || null,
    ...(cleanToken ? { tokenEncrypted: encryptString(cleanToken) } : {}),
    ...(cleanSecret ? { clientSecretEncrypted: encryptString(cleanSecret) } : {}),
    lastError: null,
    consecutiveFailures: 0,
    updatedBy: actor.id,
    updatedAt: now,
    ...(before?.enabled && before.accountId === cleanAdvId
      ? {}
      : isApiEnabled
        ? { connectedAt: now }
        : {}),
  };

  await db
    .insert(socialConnections)
    .values({ platform: "tiktok", ...updateData })
    .onConflictDoUpdate({
      target: socialConnections.platform,
      set: updateData,
    });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "settings.tiktok_connected",
    entityType: "social_connection",
    entityId: "tiktok",
    afterJson: { advertiserId: cleanAdvId || null, pageName: resolvedName, apiEnabled: isApiEnabled },
  });

  return getTikTokConnectionView();
}

export async function disconnectTikTokAccount(actor: SessionUser): Promise<TikTokConnectionView> {
  assertCanConfigureTikTok(actor);
  await db.delete(socialConnections).where(eq(socialConnections.platform, "tiktok"));
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "settings.tiktok_disconnected",
    entityType: "social_connection",
    entityId: "tiktok",
  });
  return getTikTokConnectionView();
}

/**
 * Checks TikTok Marketing API Instant Lead Gen pages health and refreshes connection status.
 * Real-time Instant Form submissions arrive automatically via POST /api/webhooks/tiktok.
 */
export async function syncTikTokLeadGeneration(): Promise<{
  instantPages: number;
  error?: string;
}> {
  const row = await getTikTokConnectionRow();
  if (!row?.enabled || !row.tokenEncrypted || !row.accountId) {
    return { instantPages: 0 };
  }

  const token = decryptString(row.tokenEncrypted);
  const url = `${TIKTOK_API_BASE}/page/get/?advertiser_id=${encodeURIComponent(
    row.accountId
  )}&business_type=LEAD_GEN&page_size=20`;

  try {
    const res = await fetch(url, {
      headers: { "Access-Token": token, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as {
      code?: number;
      message?: string;
      data?: { list?: Array<Record<string, unknown>> };
    } | null;

    if (!res.ok || !body || (typeof body.code === "number" && body.code !== 0)) {
      const msg = body?.message ?? `TikTok Lead Gen sync HTTP ${res.status}`;
      await db
        .update(socialConnections)
        .set({ lastAttemptAt: new Date(), lastError: msg.slice(0, 300), updatedAt: new Date() })
        .where(eq(socialConnections.platform, "tiktok"));
      return { instantPages: 0, error: msg };
    }

    const now = new Date();
    await db
      .update(socialConnections)
      .set({
        lastAttemptAt: now,
        lastSuccessAt: now,
        lastError: null,
        consecutiveFailures: 0,
        updatedAt: now,
      })
      .where(eq(socialConnections.platform, "tiktok"));

    return { instantPages: body.data?.list?.length ?? 0 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "TikTok sync failed.";
    await db
      .update(socialConnections)
      .set({ lastAttemptAt: new Date(), lastError: msg.slice(0, 300), updatedAt: new Date() })
      .where(eq(socialConnections.platform, "tiktok"));
    return { instantPages: 0, error: msg };
  }
}

function pickStr(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Normalises and captures either:
 * 1) Official TikTok Lead Generation Webhook payloads (`field_data` / `lead_data` / `entry[].changes[]`)
 * 2) Flat TikTok CRM / Zapier / Make JSON lead payloads
 */
export async function captureTikTokWebhookPayload(raw: Record<string, unknown>) {
  // Unwrap TikTok webhook envelopes (`entry[0].changes[0].value`, `lead_data`, `data`, or flat)
  const entryList = Array.isArray(raw.entry) ? (raw.entry as Array<Record<string, unknown>>) : [];
  const firstChange =
    entryList[0] && Array.isArray(entryList[0].changes)
      ? ((entryList[0].changes as Array<Record<string, unknown>>)[0]?.value as
          | Record<string, unknown>
          | undefined)
      : undefined;

  const container =
    (firstChange && typeof firstChange === "object" ? firstChange : null) ??
    (raw.lead_data && typeof raw.lead_data === "object"
      ? (raw.lead_data as Record<string, unknown>)
      : null) ??
    (raw.data && typeof raw.data === "object" ? (raw.data as Record<string, unknown>) : null) ??
    raw;

  const rawFields = Array.isArray(container.field_data)
    ? (container.field_data as Array<Record<string, unknown>>)
    : Array.isArray(raw.field_data)
      ? (raw.field_data as Array<Record<string, unknown>>)
      : Array.isArray(container.user_info)
        ? (container.user_info as Array<Record<string, unknown>>)
        : [];

  let firstName = pickStr(container, ["firstName", "first_name"]) ?? "";
  let lastName = pickStr(container, ["lastName", "last_name"]) ?? "";
  let fullName = pickStr(container, ["fullName", "full_name", "name", "parentName"]) ?? "";
  let phone = pickStr(container, ["phone", "phoneNumber", "phone_number", "mobile"]);
  let email = pickStr(container, ["email", "emailAddress", "email_address"]);
  let interestedClass = pickStr(container, [
    "interestedClass",
    "interested_class",
    "grade",
    "class",
    "level",
    "program",
  ]);
  const tiktokHandle = pickStr(container, ["tiktokHandle", "tiktok_handle", "username", "handle"]);
  const extraNotes: string[] = [];

  for (const item of rawFields) {
    const fieldName = String(item.name ?? item.field_name ?? item.key ?? "").trim();
    const low = fieldName.toLowerCase();
    const val = Array.isArray(item.values)
      ? item.values.map((v) => String(v ?? "").trim()).filter(Boolean).join(", ")
      : String(item.value ?? item.field_value ?? "").trim();
    if (!val) continue;

    if (low === "first_name" || low.includes("first name")) firstName = val;
    else if (low === "last_name" || low.includes("last name")) lastName = val;
    else if (low === "full_name" || low === "name" || low.includes("parent")) fullName = val;
    else if (low.includes("phone") || low.includes("mobile") || low.includes("tel")) phone = val;
    else if (low.includes("email") || val.includes("@")) email = val.toLowerCase();
    else if (
      low.includes("grade") ||
      low.includes("class") ||
      low.includes("cambridge") ||
      low.includes("year") ||
      low.includes("section") ||
      low.includes("level")
    ) {
      interestedClass = val;
    } else {
      extraNotes.push(`${fieldName || "Answer"}: ${val}`);
    }
  }

  const resolvedName =
    fullName || [firstName, lastName].filter(Boolean).join(" ") || tiktokHandle || "TikTok Lead";

  const campaignName =
    pickStr(container, ["campaignOrAccount", "campaign_name", "campaignName", "form_name", "ad_name"]) ??
    pickStr(raw, ["campaign_name", "campaignName", "form_name", "account"]) ??
    `${MEC_TIKTOK_HANDLE} · TikTok Instant Form`;

  const leadId =
    pickStr(container, ["lead_id", "leadId", "externalId", "id"]) ??
    pickStr(raw, ["lead_id", "leadId", "id"]);

  const explicitMessage = pickStr(container, ["enquiryMessage", "message", "notes", "comments"]);
  const messageLines = [
    tiktokHandle ? `TikTok: ${tiktokHandle.startsWith("@") ? tiktokHandle : `@${tiktokHandle}`}` : null,
    explicitMessage,
    ...extraNotes,
  ].filter(Boolean);

  return captureSmLead({
    platform: "tiktok",
    campaignOrAccount: campaignName,
    externalId: leadId ? `tt_lead_${leadId}` : null,
    fullName: resolvedName,
    phone,
    email,
    interestedClass,
    enquiryMessage: messageLines.join("\n") || "TikTok Lead Generation submission",
    sourceUrl:
      pickStr(container, ["sourceUrl", "videoUrl", "url"]) ?? MEC_TIKTOK_URL,
    rawPayload: raw,
  });
}
