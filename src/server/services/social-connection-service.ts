import { eq } from "drizzle-orm";
import { db } from "@/db";
import { socialConnections, systemSettings } from "@/db/schema";
import {
  CONNECTABLE_PLATFORMS,
  type ConnectablePlatform,
  DEFAULT_SOCIAL_RULES,
  REVIEW_SCORE,
  SOCIAL_PLATFORM_LABELS,
  type SocialRules,
} from "@/lib/social";
import {
  type FetchLike,
  getSocialPageName,
  refreshTikTokToken,
  type SocialCredentials,
} from "@/server/adapters/social-providers";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { decryptString, encryptString } from "@/server/crypto/file-crypto";
import { logAudit } from "./audit-service";
import { ForbiddenError } from "./family-service";

export type SocialConnectionRow = typeof socialConnections.$inferSelect;

const RULES_KEY = "social_feed_rules";
/** Renew TikTok's token when it has less than this left */
const TOKEN_RENEW_MARGIN_MS = 60 * 60_000;

/** The IDs go into request addresses, so only the shape each platform uses is accepted. */
const ACCOUNT_ID: Record<ConnectablePlatform, { pattern: RegExp; hint: string }> = {
  facebook: { pattern: /^\d{5,25}$/, hint: "The Facebook Page ID is a number." },
  instagram: { pattern: /^\d{5,25}$/, hint: "The Instagram account ID is a number, not the @name." },
  tiktok: { pattern: /^[\w-]{8,80}$/, hint: "Enter the TikTok business ID (open_id)." },
  youtube: {
    pattern: /^UC[\w-]{22}$/,
    hint: "The YouTube channel ID starts with UC and has 24 characters.",
  },
};

export interface SocialConnectionView {
  platform: ConnectablePlatform;
  enabled: boolean;
  pageName: string | null;
  accountId: string | null;
  hasToken: boolean;
  hasRefreshToken: boolean;
  clientId: string | null;
  hasClientSecret: boolean;
  lastSuccessAt: string | null;
  lastError: string | null;
}

export interface SaveSocialConnectionInput {
  accountId?: string;
  /** Leave empty to keep the saved one. The same goes for the other secrets. */
  token?: string;
  refreshToken?: string;
  clientId?: string;
  clientSecret?: string;
}

function assertCanManageSocial(actor: SessionUser) {
  if (
    !hasCapability(actor.role, "settings.users_and_system") &&
    actor.role !== "head_of_admissions" &&
    actor.role !== "marketing"
  ) {
    throw new ForbiddenError(
      "Only Super Admin, Admin, or Communications/ICT Officer can connect social media pages."
    );
  }
}

export interface DiscoveredInstagramAccount {
  facebookPageId: string;
  facebookPageName: string;
  instagramAccountId: string;
  instagramUsername: string;
  instagramName: string | null;
}

/**
 * Uses a Meta Graph API Page/User access token to discover linked Facebook Pages and
 * their connected Instagram Professional accounts (e.g. @moieducentre).
 */
export async function discoverMetaInstagramAccounts(
  token: string,
  fetchImpl: FetchLike = fetch
): Promise<DiscoveredInstagramAccount[]> {
  const cleanToken = token.trim();
  if (!cleanToken) throw new Error("Enter a Meta Page or User access token first.");

  const url = new URL("https://graph.facebook.com/v25.0/me/accounts");
  url.searchParams.set("fields", "id,name,instagram_business_account{id,username,name}");
  url.searchParams.set("limit", "25");

  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${cleanToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as {
    data?: Array<{
      id?: string;
      name?: string;
      instagram_business_account?: { id?: string; username?: string; name?: string };
    }>;
    error?: { message?: string };
  } | null;

  if (!res.ok || !body) {
    // Fallback: token might be a direct Page Access Token (query /me directly)
    const meUrl = new URL("https://graph.facebook.com/v25.0/me");
    meUrl.searchParams.set("fields", "id,name,instagram_business_account{id,username,name}");
    const meRes = await fetchImpl(meUrl, {
      headers: { Authorization: `Bearer ${cleanToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    const meBody = (await meRes.json().catch(() => null)) as {
      id?: string;
      name?: string;
      instagram_business_account?: { id?: string; username?: string; name?: string };
      error?: { message?: string };
    } | null;

    if (meRes.ok && meBody?.id && meBody.instagram_business_account?.id) {
      return [
        {
          facebookPageId: String(meBody.id),
          facebookPageName: String(meBody.name ?? "Facebook Page"),
          instagramAccountId: String(meBody.instagram_business_account.id),
          instagramUsername: String(meBody.instagram_business_account.username ?? "moieducentre"),
          instagramName: meBody.instagram_business_account.name ?? null,
        },
      ];
    }

    throw new Error(
      body?.error?.message ??
        meBody?.error?.message ??
        "Could not read linked Instagram accounts from Meta Graph API."
    );
  }

  const found: DiscoveredInstagramAccount[] = [];
  for (const page of body.data ?? []) {
    if (page.id && page.instagram_business_account?.id) {
      found.push({
        facebookPageId: String(page.id),
        facebookPageName: String(page.name ?? "Facebook Page"),
        instagramAccountId: String(page.instagram_business_account.id),
        instagramUsername: String(page.instagram_business_account.username ?? "moieducentre"),
        instagramName: page.instagram_business_account.name ?? null,
      });
    }
  }
  return found;
}

function toView(platform: ConnectablePlatform, row?: SocialConnectionRow): SocialConnectionView {
  return {
    platform,
    enabled: row?.enabled ?? false,
    pageName: row?.pageName ?? null,
    accountId: row?.accountId ?? null,
    hasToken: Boolean(row?.tokenEncrypted),
    hasRefreshToken: Boolean(row?.refreshTokenEncrypted),
    clientId: row?.clientId ?? null,
    hasClientSecret: Boolean(row?.clientSecretEncrypted),
    lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
  };
}

/** Never includes a token or secret, only whether one is saved. */
export async function listSocialConnections(): Promise<SocialConnectionView[]> {
  const rows = await db.select().from(socialConnections);
  return CONNECTABLE_PLATFORMS.map((p) => toView(p, rows.find((r) => r.platform === p)));
}

export async function getSocialRules(): Promise<SocialRules> {
  const [row] = await db
    .select({ value: systemSettings.value })
    .from(systemSettings)
    .where(eq(systemSettings.key, RULES_KEY))
    .limit(1);
  const saved = (row?.value ?? {}) as Partial<SocialRules>;
  return {
    autoAdd: typeof saved.autoAdd === "boolean" ? saved.autoAdd : DEFAULT_SOCIAL_RULES.autoAdd,
    leadScore:
      typeof saved.leadScore === "number" ? saved.leadScore : DEFAULT_SOCIAL_RULES.leadScore,
  };
}

export async function saveSocialRules(rules: SocialRules, actor: SessionUser): Promise<SocialRules> {
  assertCanManageSocial(actor);
  if (
    typeof rules.autoAdd !== "boolean" ||
    !Number.isInteger(rules.leadScore) ||
    rules.leadScore <= REVIEW_SCORE ||
    rules.leadScore > 100
  ) {
    throw new Error(`Choose a score between ${REVIEW_SCORE + 1} and 100.`);
  }
  const before = await getSocialRules();
  const value = { autoAdd: rules.autoAdd, leadScore: rules.leadScore };
  await db
    .insert(systemSettings)
    .values({ key: RULES_KEY, value: value as never, updatedBy: actor.id, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: value as never, updatedBy: actor.id, updatedAt: new Date() },
    });
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "settings.social_rules_update",
    entityType: "system_setting",
    entityId: RULES_KEY,
    beforeJson: before,
    afterJson: value,
  });
  return value;
}

/** Reads the saved token, renewing TikTok's first when it is about to run out. */
export async function loadSocialCredentials(
  row: Pick<
    SocialConnectionRow,
    | "platform"
    | "accountId"
    | "tokenEncrypted"
    | "refreshTokenEncrypted"
    | "clientId"
    | "clientSecretEncrypted"
    | "tokenExpiresAt"
  >,
  fetchImpl: FetchLike = fetch
): Promise<SocialCredentials> {
  const platform = row.platform as ConnectablePlatform;
  const label = SOCIAL_PLATFORM_LABELS[platform];
  if (!row.accountId) throw new Error(`Enter the ${label} ID first.`);

  if (platform === "instagram") {
    const [fb] = await db
      .select()
      .from(socialConnections)
      .where(eq(socialConnections.platform, "facebook"))
      .limit(1);
    const packed = row.tokenEncrypted ?? fb?.tokenEncrypted;
    if (!packed) {
      throw new Error("Connect the Facebook Page first. Instagram uses the same access token.");
    }
    return {
      platform,
      accountId: row.accountId,
      token: decryptString(packed),
      facebookPageId: fb?.accountId ?? null,
    };
  }

  if (!row.tokenEncrypted) throw new Error(`Enter the ${label} access token or key first.`);
  if (
    platform === "tiktok" &&
    row.refreshTokenEncrypted &&
    row.clientId &&
    row.clientSecretEncrypted &&
    (!row.tokenExpiresAt || row.tokenExpiresAt.getTime() - Date.now() < TOKEN_RENEW_MARGIN_MS)
  ) {
    const renewed = await refreshTikTokToken(
      {
        clientId: row.clientId,
        clientSecret: decryptString(row.clientSecretEncrypted),
        refreshToken: decryptString(row.refreshTokenEncrypted),
      },
      fetchImpl
    );
    await db
      .update(socialConnections)
      .set({
        tokenEncrypted: encryptString(renewed.token),
        refreshTokenEncrypted: encryptString(renewed.refreshToken),
        tokenExpiresAt: renewed.expiresAt,
        updatedAt: new Date(),
      })
      .where(eq(socialConnections.platform, platform));
    return { platform, accountId: row.accountId, token: renewed.token };
  }
  return { platform, accountId: row.accountId, token: decryptString(row.tokenEncrypted) };
}

/**
 * Asks the platform whose page it is, and saves what was entered only if the platform answers.
 * A mistyped token therefore never replaces one that works.
 */
export async function connectSocialPage(
  platform: ConnectablePlatform,
  input: SaveSocialConnectionInput,
  actor: SessionUser,
  fetchImpl: FetchLike = fetch
): Promise<SocialConnectionView> {
  assertCanManageSocial(actor);
  const accountId = input.accountId?.trim() ?? "";
  if (!ACCOUNT_ID[platform].pattern.test(accountId)) throw new Error(ACCOUNT_ID[platform].hint);

  const [before] = await db
    .select()
    .from(socialConnections)
    .where(eq(socialConnections.platform, platform))
    .limit(1);
  const now = new Date();
  const token = input.token?.trim();
  const refreshToken = input.refreshToken?.trim();
  const clientSecret = input.clientSecret?.trim();
  const entered = {
    accountId,
    clientId: input.clientId?.trim() || before?.clientId || null,
    ...(token
      ? {
          tokenEncrypted: encryptString(token),
          // A newly typed token has its full life ahead; TikTok's last a day
          tokenExpiresAt: platform === "tiktok" ? new Date(now.getTime() + 86_400_000) : null,
        }
      : {}),
    ...(refreshToken ? { refreshTokenEncrypted: encryptString(refreshToken) } : {}),
    ...(clientSecret ? { clientSecretEncrypted: encryptString(clientSecret) } : {}),
  };

  let pageName: string;
  try {
    const cred = await loadSocialCredentials(
      {
        platform,
        tokenEncrypted: before?.tokenEncrypted ?? null,
        refreshTokenEncrypted: before?.refreshTokenEncrypted ?? null,
        clientSecretEncrypted: before?.clientSecretEncrypted ?? null,
        tokenExpiresAt: before?.tokenExpiresAt ?? null,
        ...entered,
      },
      fetchImpl
    );
    pageName = await getSocialPageName(cred, fetchImpl);
  } catch (err) {
    const why = err instanceof Error ? err.message : "The page could not be reached.";
    throw new Error(`${SOCIAL_PLATFORM_LABELS[platform]} was not connected: ${why}`);
  }

  const alreadyReading = before?.enabled && before.accountId === accountId;
  const values = {
    ...entered,
    enabled: true,
    pageName,
    lastError: null,
    consecutiveFailures: 0,
    updatedBy: actor.id,
    updatedAt: now,
    ...(alreadyReading ? {} : { connectedAt: now, readUntil: {} }),
  };
  const [connected] = await db
    .insert(socialConnections)
    .values({ platform, ...values })
    .onConflictDoUpdate({ target: socialConnections.platform, set: values })
    .returning();
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "settings.social_page_connected",
    entityType: "social_connection",
    entityId: platform,
    afterJson: { accountId, pageName },
  });
  return toView(platform, connected);
}

/** Stops reading the page and wipes its tokens. Leads and items already brought in stay. */
export async function disconnectSocialPage(
  platform: ConnectablePlatform,
  actor: SessionUser
): Promise<SocialConnectionView> {
  assertCanManageSocial(actor);
  await db.delete(socialConnections).where(eq(socialConnections.platform, platform));
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "settings.social_page_disconnected",
    entityType: "social_connection",
    entityId: platform,
  });
  return toView(platform);
}
