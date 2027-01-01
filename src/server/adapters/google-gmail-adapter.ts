import { simpleParser } from "mailparser";
import {
  EmailSendError,
  generateRfcMessageId,
  getConfiguredSender,
  type EmailProvider,
  type EmailSendResult,
  type InboundEmailMessage as LegacyInboundMessage,
  type OutboundEmailPayload,
} from "./email-adapter";
import type {
  InboundMailboxProvider,
  InboundRawAttachment,
  InboundRawMessage,
} from "./inbound-mailbox-adapter";
import { buildRawMimeMessage, scrubSecrets } from "./mailbox-security";

export const GOOGLE_GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
] as const;

export type FetchLike = typeof fetch;

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  accessToken?: string | null;
  tokenExpiresAt?: Date | null;
  mailboxAddress?: string | null;
  onTokenRefreshed?: (tokens: { accessToken: string; expiresAt: Date }) => Promise<void>;
  fetchImpl?: FetchLike;
}

export function buildGoogleOAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  loginHint?: string | null;
}): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_GMAIL_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", params.state);
  if (params.loginHint?.trim()) {
    url.searchParams.set("login_hint", params.loginHint.trim());
  }
  return url.toString();
}

export async function exchangeGoogleOAuthCode(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: FetchLike;
}): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
  emailAddress: string;
}> {
  const fetchFn = params.fetchImpl ?? fetch;
  const secrets = [params.clientSecret, params.code];

  const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: params.code,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      redirect_uri: params.redirectUri,
      grant_type: "authorization_code",
    }).toString(),
  });

  const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(
      scrubSecrets(
        `Google sign-in failed: ${tokenJson.error_description ?? tokenJson.error ?? `HTTP ${tokenRes.status}`}`,
        secrets
      )
    );
  }
  if (!tokenJson.refresh_token) {
    throw new Error(
      "Google did not return a refresh token. Remove this app in your Google account security settings and connect again."
    );
  }

  const expiresAt = new Date(
    Date.now() + Math.max(60, (tokenJson.expires_in ?? 3600) - 60) * 1000
  );

  const profileRes = await fetchFn("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  const profileJson = (await profileRes.json().catch(() => ({}))) as {
    emailAddress?: string;
    error?: { message?: string };
  };
  if (!profileRes.ok || !profileJson.emailAddress) {
    throw new Error(
      scrubSecrets(
        `Connected to Google, but could not read the Gmail profile: ${profileJson.error?.message ?? `HTTP ${profileRes.status}`}`,
        [...secrets, tokenJson.access_token, tokenJson.refresh_token]
      )
    );
  }

  return {
    accessToken: tokenJson.access_token,
    refreshToken: tokenJson.refresh_token,
    expiresAt,
    emailAddress: profileJson.emailAddress.toLowerCase(),
  };
}

export async function refreshGoogleAccessToken(
  cfg: GoogleOAuthConfig
): Promise<{ accessToken: string; expiresAt: Date }> {
  const fetchFn = cfg.fetchImpl ?? fetch;
  const secrets = [cfg.clientSecret, cfg.refreshToken, cfg.accessToken];

  if (
    cfg.accessToken &&
    cfg.tokenExpiresAt &&
    cfg.tokenExpiresAt.getTime() > Date.now() + 60_000
  ) {
    return { accessToken: cfg.accessToken, expiresAt: cfg.tokenExpiresAt };
  }

  const res = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: "refresh_token",
    }).toString(),
  });

  const json = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!res.ok || !json.access_token) {
    throw new Error(
      scrubSecrets(
        `Could not refresh Google access token: ${json.error_description ?? json.error ?? `HTTP ${res.status}`}`,
        secrets
      )
    );
  }

  const expiresAt = new Date(Date.now() + Math.max(60, (json.expires_in ?? 3600) - 60) * 1000);
  if (cfg.onTokenRefreshed) {
    await cfg.onTokenRefreshed({ accessToken: json.access_token, expiresAt });
  }
  return { accessToken: json.access_token, expiresAt };
}

function toBase64Url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(str: string): Buffer {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const fixed = mod === 0 ? padded : padded + "=".repeat(4 - mod);
  return Buffer.from(fixed, "base64");
}

function stripHtmlBasic(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Checks Google Gmail API sign-in for both sending and receiving WITHOUT sending any email.
 */
export async function testGoogleGmailConnection(cfg: GoogleOAuthConfig): Promise<{
  ok: boolean;
  emailAddress?: string;
  error?: string;
}> {
  const fetchFn = cfg.fetchImpl ?? fetch;
  const secrets = [cfg.clientSecret, cfg.refreshToken, cfg.accessToken];

  try {
    const { accessToken } = await refreshGoogleAccessToken({ ...cfg, accessToken: null });
    const allSecrets = [...secrets, accessToken];

    const profileRes = await fetchFn("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const profileJson = (await profileRes.json().catch(() => ({}))) as {
      emailAddress?: string;
      error?: { message?: string };
    };
    if (!profileRes.ok || !profileJson.emailAddress) {
      return {
        ok: false,
        error: scrubSecrets(
          `Gmail read check failed: ${profileJson.error?.message ?? `HTTP ${profileRes.status}`}`,
          allSecrets
        ),
      };
    }

    const infoRes = await fetchFn(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
    );
    const infoJson = (await infoRes.json().catch(() => ({}))) as {
      scope?: string;
      error_description?: string;
    };
    if (!infoRes.ok) {
      return {
        ok: false,
        error: scrubSecrets(
          `Could not verify Google token permissions: ${infoJson.error_description ?? `HTTP ${infoRes.status}`}`,
          allSecrets
        ),
      };
    }
    const scopes = new Set((infoJson.scope ?? "").split(/\s+/).filter(Boolean));
    const missing: string[] = [];
    if (!scopes.has("https://www.googleapis.com/auth/gmail.send")) missing.push("gmail.send");
    if (!scopes.has("https://www.googleapis.com/auth/gmail.readonly")) missing.push("gmail.readonly");
    if (missing.length > 0) {
      return {
        ok: false,
        error: `Google connection is missing required permissions: ${missing.join(", ")}. Disconnect and connect with Google again.`,
      };
    }

    return { ok: true, emailAddress: profileJson.emailAddress.toLowerCase() };
  } catch (err) {
    return {
      ok: false,
      error: scrubSecrets(err instanceof Error ? err.message : String(err), secrets),
    };
  }
}

/**
 * Gmail API EmailProvider (sends RFC 2822 raw MIME via users.messages.send).
 */
export class GoogleGmailEmailProvider implements EmailProvider {
  readonly name = "google_workspace";
  private readonly cfg: GoogleOAuthConfig;

  constructor(cfg: GoogleOAuthConfig) {
    this.cfg = cfg;
  }

  async sendEmail(payload: OutboundEmailPayload): Promise<EmailSendResult> {
    const fetchFn = this.cfg.fetchImpl ?? fetch;
    const secrets = [this.cfg.clientSecret, this.cfg.refreshToken, this.cfg.accessToken];

    let accessToken: string;
    try {
      const token = await refreshGoogleAccessToken(this.cfg);
      accessToken = token.accessToken;
    } catch (err) {
      throw new EmailSendError(
        scrubSecrets(err instanceof Error ? err.message : String(err), secrets),
        "rejected_before_accept"
      );
    }

    const sender = getConfiguredSender();
    const fromHeader =
      payload.from ??
      (this.cfg.mailboxAddress
        ? `"${sender.fromName.replace(/"/g, "")}" <${this.cfg.mailboxAddress}>`
        : sender.formattedFrom);
    const rfcMessageId = payload.rfcMessageId ?? generateRfcMessageId();

    const rawMime = await buildRawMimeMessage(payload, fromHeader, rfcMessageId);
    const rawBase64Url = toBase64Url(rawMime);

    let res: Response;
    try {
      res = await fetchFn("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw: rawBase64Url }),
      });
    } catch (err) {
      throw new EmailSendError(
        scrubSecrets(
          `Gmail send connection interrupted (delivery uncertain): ${err instanceof Error ? err.message : String(err)}`,
          [...secrets, accessToken]
        ),
        "uncertain_delivery"
      );
    }

    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: { message?: string };
    };

    if (!res.ok) {
      const kind =
        res.status >= 500 || res.status === 408 ? "uncertain_delivery" : "rejected_before_accept";
      throw new EmailSendError(
        scrubSecrets(
          `Gmail API rejected the message (HTTP ${res.status}): ${json.error?.message ?? "Unknown error"}`,
          [...secrets, accessToken]
        ),
        kind
      );
    }

    return {
      externalMessageId: rfcMessageId,
      provider: this.name,
      deliveryMode: "live",
      sentAt: new Date(),
    };
  }

  async fetchInboundSince(): Promise<LegacyInboundMessage[]> {
    return [];
  }
}

interface GmailCursor {
  historyId: string;
}

function parseGmailCursor(raw: string | null): GmailCursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GmailCursor>;
    if (typeof parsed.historyId === "string" && parsed.historyId.length > 0) {
      return { historyId: parsed.historyId };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Gmail API InboundMailboxProvider (strictly read-only via gmail.readonly).
 * Starts from NOW on first connection (records profile.historyId without importing old mail).
 */
export class GoogleGmailInboundProvider implements InboundMailboxProvider {
  readonly name = "google_workspace";
  private readonly cfg: GoogleOAuthConfig;

  constructor(cfg: GoogleOAuthConfig) {
    this.cfg = cfg;
  }

  async fetchNewMessages(
    cursor: string | null,
    limit: number
  ): Promise<{ items: InboundRawMessage[]; nextCursor: string | null }> {
    const fetchFn = this.cfg.fetchImpl ?? fetch;
    const secrets = [this.cfg.clientSecret, this.cfg.refreshToken, this.cfg.accessToken];

    const { accessToken } = await refreshGoogleAccessToken(this.cfg);
    const allSecrets = [...secrets, accessToken];
    const headers = { Authorization: `Bearer ${accessToken}` };

    const getProfileHistoryId = async (): Promise<string> => {
      const pRes = await fetchFn("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
        headers,
      });
      const pJson = (await pRes.json().catch(() => ({}))) as {
        historyId?: string;
        error?: { message?: string };
      };
      if (!pRes.ok || !pJson.historyId) {
        throw new Error(
          scrubSecrets(
            `Gmail profile read failed: ${pJson.error?.message ?? `HTTP ${pRes.status}`}`,
            allSecrets
          )
        );
      }
      return String(pJson.historyId);
    };

    const existing = parseGmailCursor(cursor);

    // First connection: establish baseline from NOW and import 0 old messages
    if (!existing) {
      const historyId = await getProfileHistoryId();
      return {
        items: [],
        nextCursor: JSON.stringify({ historyId }),
      };
    }

    const histUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/history");
    histUrl.searchParams.set("startHistoryId", existing.historyId);
    histUrl.searchParams.set("historyTypes", "messageAdded");
    histUrl.searchParams.set("labelId", "INBOX");

    const histRes = await fetchFn(histUrl.toString(), { headers });
    if (histRes.status === 404) {
      const freshHistoryId = await getProfileHistoryId();
      return {
        items: [],
        nextCursor: JSON.stringify({ historyId: freshHistoryId }),
      };
    }
    const histJson = (await histRes.json().catch(() => ({}))) as {
      history?: Array<{
        messagesAdded?: Array<{ message?: { id?: string; labelIds?: string[] } }>;
      }>;
      historyId?: string;
      error?: { message?: string };
    };
    if (!histRes.ok) {
      throw new Error(
        scrubSecrets(
          `Gmail history check failed: ${histJson.error?.message ?? `HTTP ${histRes.status}`}`,
          allSecrets
        )
      );
    }

    const addedIds: string[] = [];
    const seen = new Set<string>();
    for (const h of histJson.history ?? []) {
      for (const item of h.messagesAdded ?? []) {
        const id = item.message?.id;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        addedIds.push(id);
      }
    }

    const toFetch = addedIds.slice(0, Math.max(1, limit));
    const items: InboundRawMessage[] = [];

    for (const msgId of toFetch) {
      const mRes = await fetchFn(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msgId)}?format=raw`,
        { headers }
      );
      if (mRes.status === 404) continue;
      const mJson = (await mRes.json().catch(() => ({}))) as {
        id?: string;
        raw?: string;
        internalDate?: string;
      };
      if (!mRes.ok || !mJson.raw) continue;

      const rawBuffer = fromBase64Url(mJson.raw);
      const parsed = await simpleParser(rawBuffer);

      const headerRecord: Record<string, string> = {};
      parsed.headers.forEach((value, key) => {
        if (typeof value === "string") {
          headerRecord[key.toLowerCase()] = value;
        } else if (Array.isArray(value)) {
          headerRecord[key.toLowerCase()] = value.map(String).join(" ");
        } else if (value && typeof value === "object" && "text" in value) {
          headerRecord[key.toLowerCase()] = String((value as { text?: string }).text ?? "");
        }
      });

      const fromAddr = parsed.from?.value?.[0];
      const toAddr = Array.isArray(parsed.to)
        ? parsed.to[0]?.value?.[0]?.address
        : parsed.to?.value?.[0]?.address;

      const refsRaw = parsed.references;
      const references = Array.isArray(refsRaw)
        ? refsRaw.map((r) => String(r).trim()).filter(Boolean)
        : typeof refsRaw === "string" && refsRaw.trim()
          ? refsRaw.trim().split(/\s+/).filter(Boolean)
          : [];

      const bodyText =
        (parsed.text && parsed.text.trim()) ||
        (typeof parsed.html === "string" ? stripHtmlBasic(parsed.html) : "") ||
        "";

      const attachments: InboundRawAttachment[] = (parsed.attachments ?? []).map((att) => ({
        filename: att.filename || "attachment",
        mimeType: att.contentType || "application/octet-stream",
        contentBase64: att.content.toString("base64"),
        sizeBytes: att.size ?? att.content.length,
      }));

      const receivedMs = mJson.internalDate ? Number(mJson.internalDate) : Date.now();
      const receivedAt = Number.isFinite(receivedMs) ? new Date(receivedMs) : new Date();

      items.push({
        providerMessageId: `gmail:${msgId}`,
        rfcMessageId: parsed.messageId?.trim() || headerRecord["message-id"] || null,
        inReplyTo: parsed.inReplyTo?.trim() || headerRecord["in-reply-to"] || null,
        references,
        fromEmail: (fromAddr?.address ?? "").trim().toLowerCase(),
        fromName: fromAddr?.name?.trim() || null,
        toEmail: (toAddr ?? this.cfg.mailboxAddress ?? "").trim().toLowerCase() || null,
        subject: parsed.subject?.trim() || "(no subject)",
        bodyText,
        headers: headerRecord,
        attachments,
        receivedAt,
      });
    }

    const nextHistoryId = histJson.historyId ? String(histJson.historyId) : existing.historyId;
    return {
      items,
      nextCursor: JSON.stringify({ historyId: nextHistoryId }),
    };
  }
}
