import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { socialConnections } from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import { decryptString, encryptString } from "@/server/crypto/file-crypto";
import { logAudit } from "./audit-service";
import { ForbiddenError } from "./family-service";
import { captureSmLead } from "./sm-leads-service";

const LINKEDIN_API_VERSION = "202501";
export const MEC_LINKEDIN_ORG_ID = "34716974";
export const MEC_LINKEDIN_URL = "https://ke.linkedin.com/company/moi-educational-centre";
export const MEC_LINKEDIN_ADMIN_URL = "https://www.linkedin.com/company/34716974/admin/dashboard/";

function assertCanConfigureLinkedIn(actor: SessionUser) {
  if (
    actor.role !== "super_admin" &&
    actor.role !== "head_of_admissions" &&
    actor.role !== "marketing"
  ) {
    throw new ForbiddenError(
      "Only Super Admin, Admin, or Communications/ICT Officer can configure LinkedIn."
    );
  }
}

export interface LinkedInConnectionView {
  enabled: boolean;
  pageName: string | null;
  organizationId: string | null;
  clientId: string | null;
  hasToken: boolean;
  hasClientSecret: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
}

export async function getLinkedInConnectionRow() {
  const [row] = await db
    .select()
    .from(socialConnections)
    .where(eq(socialConnections.platform, "linkedin"))
    .limit(1);
  return row ?? null;
}

export async function getLinkedInConnectionView(): Promise<LinkedInConnectionView> {
  const row = await getLinkedInConnectionRow();
  return {
    enabled: row?.enabled ?? false,
    pageName: row?.pageName ?? null,
    organizationId: row?.accountId ?? null,
    clientId: row?.clientId ?? null,
    hasToken: Boolean(row?.tokenEncrypted),
    hasClientSecret: Boolean(row?.clientSecretEncrypted),
    lastSuccessAt: row?.lastSuccessAt ? row.lastSuccessAt.toISOString() : null,
    lastError: row?.lastError ?? null,
  };
}

export async function resolveLinkedInSigningSecret(): Promise<string | null> {
  const envSecret = process.env.LINKEDIN_CLIENT_SECRET?.trim();
  if (envSecret) return envSecret;

  const row = await getLinkedInConnectionRow();
  if (row?.clientSecretEncrypted) {
    try {
      return decryptString(row.clientSecretEncrypted);
    } catch {
      // Fall through to SOCIAL_WEBHOOK_SECRET
    }
  }
  return process.env.SOCIAL_WEBHOOK_SECRET?.trim() || null;
}

export function computeLinkedInChallengeResponse(
  challengeCode: string,
  clientSecret: string
): string {
  return crypto
    .createHmac("sha256", clientSecret)
    .update(challengeCode, "utf8")
    .digest("hex");
}

export function verifyLinkedInSignature(
  rawBody: string,
  signatureHeader: string | null,
  clientSecret: string | null
): boolean {
  if (!signatureHeader || !clientSecret) return false;
  const clean = signatureHeader.trim();
  // LinkedIn sends `hmacsha256=<hex>` computed over `hmacsha256` + rawBody (v2) or rawBody
  const hex = clean.replace(/^hmacsha256=/i, "");
  const candidates = [
    crypto.createHmac("sha256", clientSecret).update(`hmacsha256${rawBody}`, "utf8").digest("hex"),
    crypto.createHmac("sha256", clientSecret).update(rawBody, "utf8").digest("hex"),
  ];
  for (const exp of candidates) {
    const a = Buffer.from(hex);
    const b = Buffer.from(exp);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

function linkedInHeaders(token: string) {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": LINKEDIN_API_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
    Accept: "application/json",
  };
}

export interface DiscoveredLinkedInOrg {
  organizationId: string;
  organizationUrn: string;
  name: string;
  vanityName: string | null;
}

/**
 * Discovers LinkedIn Organization pages the OAuth Access Token administers
 * (e.g. Moi Educational Centre) via LinkedIn's organizationAcls endpoint.
 */
export async function discoverLinkedInOrganizations(
  accessToken: string
): Promise<DiscoveredLinkedInOrg[]> {
  const token = accessToken.trim();
  if (!token) throw new Error("Paste your LinkedIn OAuth Access Token first.");

  const aclRes = await fetch(
    "https://api.linkedin.com/rest/organizationAcls?q=roleAssignee&state=APPROVED",
    {
      headers: linkedInHeaders(token),
      signal: AbortSignal.timeout(15_000),
    }
  );
  const aclJson = (await aclRes.json().catch(() => null)) as {
    elements?: Array<{ organization?: string; organizationalTarget?: string }>;
    message?: string;
  } | null;

  if (!aclRes.ok || !aclJson) {
    throw new Error(
      aclJson?.message ??
        `LinkedIn API returned HTTP ${aclRes.status}. Ensure the token has r_organization_admin or rw_organization_admin scope.`
    );
  }

  const urns = Array.from(
    new Set(
      (aclJson.elements ?? [])
        .map((e) => e.organization ?? e.organizationalTarget ?? "")
        .filter((u) => u.startsWith("urn:li:organization:"))
    )
  );

  const orgs: DiscoveredLinkedInOrg[] = [];
  for (const urn of urns.slice(0, 15)) {
    const id = urn.replace("urn:li:organization:", "");
    try {
      const orgRes = await fetch(
        `https://api.linkedin.com/rest/organizations/${encodeURIComponent(id)}`,
        {
          headers: linkedInHeaders(token),
          signal: AbortSignal.timeout(10_000),
        }
      );
      const orgBody = (await orgRes.json().catch(() => null)) as {
        localizedName?: string;
        vanityName?: string;
      } | null;
      orgs.push({
        organizationId: id,
        organizationUrn: urn,
        name: orgBody?.localizedName || `LinkedIn Organization ${id}`,
        vanityName: orgBody?.vanityName ?? null,
      });
    } catch {
      orgs.push({
        organizationId: id,
        organizationUrn: urn,
        name: `LinkedIn Organization ${id}`,
        vanityName: null,
      });
    }
  }
  return orgs;
}

export async function connectLinkedInOrganization(
  input: {
    organizationId: string;
    accessToken?: string;
    clientId?: string;
    clientSecret?: string;
    pageName?: string;
  },
  actor: SessionUser
): Promise<LinkedInConnectionView> {
  assertCanConfigureLinkedIn(actor);
  const orgId = input.organizationId.trim().replace(/^urn:li:organization:/i, "");
  if (!/^\d{3,25}$/.test(orgId)) {
    throw new Error("LinkedIn Organization ID must be numeric (e.g. from your Company Page admin URL).");
  }

  const before = await getLinkedInConnectionRow();
  const cleanToken = input.accessToken?.trim();
  const cleanSecret = input.clientSecret?.trim();
  const effectiveToken =
    cleanToken || (before?.tokenEncrypted ? decryptString(before.tokenEncrypted) : "");

  if (!effectiveToken && !cleanSecret) {
    throw new Error(
      "Paste your LinkedIn OAuth Access Token (or App Client Secret for webhook HMAC validation)."
    );
  }

  let resolvedName = input.pageName?.trim() || before?.pageName || "Moi Educational Centre";
  let isApiEnabled = before?.enabled ?? false;

  // Validate OAuth token live against LinkedIn API whenever a token is supplied or already stored
  if (effectiveToken) {
    const orgRes = await fetch(
      `https://api.linkedin.com/rest/organizations/${encodeURIComponent(orgId)}`,
      {
        headers: linkedInHeaders(effectiveToken),
        signal: AbortSignal.timeout(12_000),
      }
    );
    if (orgRes.ok) {
      const orgBody = (await orgRes.json().catch(() => null)) as { localizedName?: string } | null;
      if (orgBody?.localizedName) resolvedName = orgBody.localizedName;
      isApiEnabled = true;
    } else {
      // Fallback check on /v2/userinfo in case token only has Lead Sync permissions
      const meRes = await fetch("https://api.linkedin.com/v2/userinfo", {
        headers: { Authorization: `Bearer ${effectiveToken}`, Accept: "application/json" },
        signal: AbortSignal.timeout(10_000),
      });
      if (!meRes.ok) {
        const errBody = (await orgRes.json().catch(() => null)) as { message?: string } | null;
        throw new Error(
          `LinkedIn token could not be verified: ${errBody?.message ?? `HTTP ${orgRes.status}`}`
        );
      }
      isApiEnabled = true;
    }
  }

  const now = new Date();
  const updateData = {
    accountId: orgId,
    pageName: resolvedName,
    enabled: isApiEnabled,
    clientId: input.clientId?.trim() || before?.clientId || null,
    ...(cleanToken ? { tokenEncrypted: encryptString(cleanToken) } : {}),
    ...(cleanSecret ? { clientSecretEncrypted: encryptString(cleanSecret) } : {}),
    lastError: null,
    consecutiveFailures: 0,
    updatedBy: actor.id,
    updatedAt: now,
    ...(before?.enabled && before.accountId === orgId ? {} : isApiEnabled ? { connectedAt: now } : {}),
  };

  await db
    .insert(socialConnections)
    .values({ platform: "linkedin", ...updateData })
    .onConflictDoUpdate({
      target: socialConnections.platform,
      set: updateData,
    });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "settings.linkedin_connected",
    entityType: "social_connection",
    entityId: "linkedin",
    afterJson: { organizationId: orgId, pageName: resolvedName },
  });

  return getLinkedInConnectionView();
}

export async function disconnectLinkedInOrganization(actor: SessionUser): Promise<LinkedInConnectionView> {
  assertCanConfigureLinkedIn(actor);
  await db.delete(socialConnections).where(eq(socialConnections.platform, "linkedin"));
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "settings.linkedin_disconnected",
    entityType: "social_connection",
    entityId: "linkedin",
  });
  return getLinkedInConnectionView();
}

interface ParsedLinkedInLeadResponse {
  externalId: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  interestedClass: string | null;
  campaignOrAccount: string;
  enquiryMessage: string;
  rawPayload: Record<string, unknown>;
}

function parseLinkedInFormResponse(raw: Record<string, unknown>): ParsedLinkedInLeadResponse {
  const id = String(raw.id ?? raw.leadGenFormResponse ?? crypto.randomUUID());
  const formResponse = (raw.formResponse ?? raw) as Record<string, unknown>;
  const answers = Array.isArray(formResponse.answers)
    ? (formResponse.answers as Array<Record<string, unknown>>)
    : [];

  let firstName = "";
  let lastName = "";
  let fullName = "";
  let email: string | null = null;
  let phone: string | null = null;
  let company = "";
  let title = "";
  let interestedClass: string | null = null;
  const notes: string[] = [];

  for (const a of answers) {
    const qId = String(a.questionId ?? a.name ?? "").toLowerCase();
    const details = (a.answerDetails ?? a) as Record<string, unknown>;
    const textVal =
      typeof details.textQuestionAnswer === "object" && details.textQuestionAnswer
        ? String((details.textQuestionAnswer as Record<string, unknown>).answer ?? "").trim()
        : typeof details.value === "string"
          ? details.value.trim()
          : typeof a.value === "string"
            ? a.value.trim()
            : "";

    if (!textVal) continue;
    if (qId.includes("first")) firstName = textVal;
    else if (qId.includes("last")) lastName = textVal;
    else if (qId.includes("full") || qId === "name") fullName = textVal;
    else if (qId.includes("email") || textVal.includes("@")) email = textVal.toLowerCase();
    else if (qId.includes("phone") || qId.includes("mobile")) phone = textVal;
    else if (qId.includes("company")) company = textVal;
    else if (qId.includes("title") || qId.includes("role")) title = textVal;
    else if (qId.includes("grade") || qId.includes("class") || qId.includes("cambridge") || qId.includes("level")) {
      interestedClass = textVal;
    } else {
      notes.push(`${qId || "Answer"}: ${textVal}`);
    }
  }

  const resolvedName = fullName || [firstName, lastName].filter(Boolean).join(" ") || "LinkedIn Lead";
  const summaryLines = [
    title && company ? `${title} at ${company}` : title || company || null,
    ...notes,
  ].filter(Boolean);

  return {
    externalId: `li_lead_${id}`,
    fullName: resolvedName,
    phone,
    email,
    interestedClass,
    campaignOrAccount: "Moi Educational Centre · LinkedIn Lead Gen Form",
    enquiryMessage: summaryLines.join("\n") || "LinkedIn Lead Gen Form submission",
    rawPayload: raw,
  };
}

/** Fetches one Lead Form response by URN when LinkedIn triggers a LEAD_ACTION webhook. */
export async function fetchAndCaptureLinkedInLeadByUrn(leadFormResponseUrn: string) {
  const row = await getLinkedInConnectionRow();
  if (!row?.tokenEncrypted) return null;

  const token = decryptString(row.tokenEncrypted);
  const res = await fetch(
    `https://api.linkedin.com/rest/leadFormResponses/${encodeURIComponent(leadFormResponseUrn)}`,
    {
      headers: linkedInHeaders(token),
      signal: AbortSignal.timeout(12_000),
    }
  );
  if (!res.ok) return null;

  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return null;

  const parsed = parseLinkedInFormResponse(body);
  return captureSmLead({
    platform: "linkedin",
    campaignOrAccount: parsed.campaignOrAccount,
    externalId: parsed.externalId,
    fullName: parsed.fullName,
    phone: parsed.phone,
    email: parsed.email,
    interestedClass: parsed.interestedClass,
    enquiryMessage: parsed.enquiryMessage,
    sourceUrl: MEC_LINKEDIN_URL,
    rawPayload: parsed.rawPayload,
  });
}

/** Pulls recent Company Page Lead Gen Form responses via LinkedIn Marketing API. */
export async function syncLinkedInLeadFormResponses(): Promise<{
  synced: number;
  duplicates: number;
  error?: string;
}> {
  const row = await getLinkedInConnectionRow();
  if (!row?.enabled || !row.tokenEncrypted || !row.accountId) {
    return { synced: 0, duplicates: 0 };
  }

  const token = decryptString(row.tokenEncrypted);
  const owner = `(organization:urn:li:organization:${row.accountId})`;
  const url = `https://api.linkedin.com/rest/leadFormResponses?q=owner&owner=${encodeURIComponent(
    owner
  )}&leadType=(leadType:COMPANY)&count=50`;

  try {
    const res = await fetch(url, {
      headers: linkedInHeaders(token),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as {
      elements?: Array<Record<string, unknown>>;
      message?: string;
    } | null;

    if (!res.ok || !body) {
      const msg = body?.message ?? `LinkedIn Lead Sync HTTP ${res.status}`;
      await db
        .update(socialConnections)
        .set({ lastAttemptAt: new Date(), lastError: msg.slice(0, 300), updatedAt: new Date() })
        .where(eq(socialConnections.platform, "linkedin"));
      return { synced: 0, duplicates: 0, error: msg };
    }

    let synced = 0;
    let duplicates = 0;
    for (const item of body.elements ?? []) {
      const parsed = parseLinkedInFormResponse(item);
      const created = await captureSmLead({
        platform: "linkedin",
        campaignOrAccount: parsed.campaignOrAccount,
        externalId: parsed.externalId,
        fullName: parsed.fullName,
        phone: parsed.phone,
        email: parsed.email,
        interestedClass: parsed.interestedClass,
        enquiryMessage: parsed.enquiryMessage,
        sourceUrl: MEC_LINKEDIN_URL,
        rawPayload: parsed.rawPayload,
      });
      if (created.isDuplicate) duplicates++;
      else synced++;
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
      .where(eq(socialConnections.platform, "linkedin"));

    return { synced, duplicates };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "LinkedIn sync failed.";
    await db
      .update(socialConnections)
      .set({ lastAttemptAt: new Date(), lastError: msg.slice(0, 300), updatedAt: new Date() })
      .where(eq(socialConnections.platform, "linkedin"));
    return { synced: 0, duplicates: 0, error: msg };
  }
}
