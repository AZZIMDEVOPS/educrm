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
import type { FetchLike } from "./google-gmail-adapter";

export interface MicrosoftGraphConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  mailboxAddress: string;
  fetchImpl?: FetchLike;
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
 * Acquires an app-only (client_credentials) access token from Microsoft Entra ID.
 * Uses Microsoft Graph directly — never password SMTP.
 */
export async function acquireMicrosoftGraphToken(
  cfg: MicrosoftGraphConfig
): Promise<{ accessToken: string; expiresIn: number }> {
  const fetchFn = cfg.fetchImpl ?? fetch;
  const secrets = [cfg.clientSecret];

  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`;
  const res = await fetchFn(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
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
        `Microsoft 365 sign-in failed: ${json.error_description ?? json.error ?? `HTTP ${res.status}`}`,
        secrets
      )
    );
  }

  return {
    accessToken: json.access_token,
    expiresIn: json.expires_in ?? 3600,
  };
}

function decodeJwtRoles(accessToken: string): string[] | null {
  try {
    const parts = accessToken.split(".");
    if (parts.length < 2) return null;
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const mod = padded.length % 4;
    const fixed = mod === 0 ? padded : padded + "=".repeat(4 - mod);
    const payload = JSON.parse(Buffer.from(fixed, "base64").toString("utf8")) as {
      roles?: unknown;
    };
    if (Array.isArray(payload.roles)) {
      return payload.roles.map(String);
    }
    return [];
  } catch {
    return null;
  }
}

/**
 * Tests Microsoft Graph app-only sign-in, checks Mail.Send + Mail.Read roles,
 * and verifies Inbox access on the configured mailbox (checks Exchange RBAC scope).
 * Sends nothing.
 */
export async function testMicrosoftGraphConnection(cfg: MicrosoftGraphConfig): Promise<{
  ok: boolean;
  error?: string;
}> {
  const fetchFn = cfg.fetchImpl ?? fetch;
  const secrets = [cfg.clientSecret];

  try {
    const { accessToken } = await acquireMicrosoftGraphToken(cfg);
    const allSecrets = [...secrets, accessToken];

    const roles = decodeJwtRoles(accessToken);
    if (roles !== null) {
      const missing: string[] = [];
      if (!roles.includes("Mail.Send")) missing.push("Mail.Send");
      if (!roles.includes("Mail.Read") && !roles.includes("Mail.ReadWrite")) {
        missing.push("Mail.Read");
      }
      if (missing.length > 0) {
        return {
          ok: false,
          error: `Microsoft Entra app is missing Application permissions: ${missing.join(", ")} (remember to grant admin consent).`,
        };
      }
    }

    const inboxUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(
      cfg.mailboxAddress
    )}/mailFolders/Inbox?$select=id,displayName`;

    const res = await fetchFn(inboxUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as {
        error?: { code?: string; message?: string };
      };
      const detail = errJson.error?.message ?? errJson.error?.code ?? `HTTP ${res.status}`;
      const hint =
        res.status === 403
          ? " Check that Exchange RBAC for Applications grants Application Mail.Read and Application Mail.Send on this mailbox."
          : "";
      return {
        ok: false,
        error: scrubSecrets(`Could not access Microsoft 365 mailbox: ${detail}.${hint}`, allSecrets),
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: scrubSecrets(err instanceof Error ? err.message : String(err), secrets),
    };
  }
}

/**
 * Microsoft Graph EmailProvider.
 * Sends as Base64-encoded RFC 2822 MIME with Content-Type: text/plain to
 * POST /users/{mailbox}/sendMail so In-Reply-To, References, List-Unsubscribe,
 * Message-ID, and X-MEC-ONE-Outbound headers are preserved.
 */
export class MicrosoftGraphEmailProvider implements EmailProvider {
  readonly name = "microsoft_365";
  private readonly cfg: MicrosoftGraphConfig;

  constructor(cfg: MicrosoftGraphConfig) {
    this.cfg = cfg;
  }

  async sendEmail(payload: OutboundEmailPayload): Promise<EmailSendResult> {
    const fetchFn = this.cfg.fetchImpl ?? fetch;
    const secrets = [this.cfg.clientSecret];

    let accessToken: string;
    try {
      const token = await acquireMicrosoftGraphToken(this.cfg);
      accessToken = token.accessToken;
    } catch (err) {
      throw new EmailSendError(
        scrubSecrets(err instanceof Error ? err.message : String(err), secrets),
        "rejected_before_accept"
      );
    }

    const sender = getConfiguredSender();
    const fromHeader =
      payload.from ?? `"${sender.fromName.replace(/"/g, "")}" <${this.cfg.mailboxAddress}>`;
    const rfcMessageId = payload.rfcMessageId ?? generateRfcMessageId();

    const rawMime = await buildRawMimeMessage(payload, fromHeader, rfcMessageId);
    const base64Mime = rawMime.toString("base64");

    const sendUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(
      this.cfg.mailboxAddress
    )}/sendMail`;

    let res: Response;
    try {
      res = await fetchFn(sendUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "text/plain",
        },
        body: base64Mime,
      });
    } catch (err) {
      throw new EmailSendError(
        scrubSecrets(
          `Microsoft Graph send connection interrupted (delivery uncertain): ${err instanceof Error ? err.message : String(err)}`,
          [...secrets, accessToken]
        ),
        "uncertain_delivery"
      );
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const kind =
        res.status >= 500 || res.status === 408 ? "uncertain_delivery" : "rejected_before_accept";
      throw new EmailSendError(
        scrubSecrets(
          `Microsoft Graph rejected the message (HTTP ${res.status}): ${errText.slice(0, 200) || "Unknown error"}`,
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

interface GraphCursor {
  sinceIso: string;
  seenIds: string[];
}

function parseGraphCursor(raw: string | null): GraphCursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GraphCursor>;
    if (typeof parsed.sinceIso === "string" && !Number.isNaN(Date.parse(parsed.sinceIso))) {
      return {
        sinceIso: parsed.sinceIso,
        seenIds: Array.isArray(parsed.seenIds) ? parsed.seenIds.map(String) : [],
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Microsoft Graph InboundMailboxProvider (read-only via Mail.Read).
 * Starts from NOW on first connection (imports 0 old messages).
 * Never deletes, moves, or marks messages as read.
 */
export class MicrosoftGraphInboundProvider implements InboundMailboxProvider {
  readonly name = "microsoft_365";
  private readonly cfg: MicrosoftGraphConfig;

  constructor(cfg: MicrosoftGraphConfig) {
    this.cfg = cfg;
  }

  async fetchNewMessages(
    cursor: string | null,
    limit: number
  ): Promise<{ items: InboundRawMessage[]; nextCursor: string | null }> {
    const fetchFn = this.cfg.fetchImpl ?? fetch;
    const secrets = [this.cfg.clientSecret];

    const { accessToken } = await acquireMicrosoftGraphToken(this.cfg);
    const allSecrets = [...secrets, accessToken];
    const headers = { Authorization: `Bearer ${accessToken}` };

    const existing = parseGraphCursor(cursor);

    // First connection: start from NOW and import 0 old messages
    if (!existing) {
      return {
        items: [],
        nextCursor: JSON.stringify({ sinceIso: new Date().toISOString(), seenIds: [] }),
      };
    }

    const listUrl = new URL(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(
        this.cfg.mailboxAddress
      )}/mailFolders/Inbox/messages`
    );
    listUrl.searchParams.set("$filter", `receivedDateTime ge ${existing.sinceIso}`);
    listUrl.searchParams.set("$select", "id,receivedDateTime");
    listUrl.searchParams.set("$orderby", "receivedDateTime asc");
    listUrl.searchParams.set("$top", String(Math.max(1, limit)));

    const listRes = await fetchFn(listUrl.toString(), { headers });
    const listJson = (await listRes.json().catch(() => ({}))) as {
      value?: Array<{ id?: string; receivedDateTime?: string }>;
      error?: { message?: string };
    };
    if (!listRes.ok) {
      throw new Error(
        scrubSecrets(
          `Microsoft Graph inbox check failed: ${listJson.error?.message ?? `HTTP ${listRes.status}`}`,
          allSecrets
        )
      );
    }

    const seenSet = new Set(existing.seenIds);
    const items: InboundRawMessage[] = [];
    let maxIso = existing.sinceIso;
    const newSeenIds = new Set(existing.seenIds);

    for (const item of listJson.value ?? []) {
      const msgId = item.id;
      if (!msgId || seenSet.has(msgId)) continue;

      const mimeRes = await fetchFn(
        `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(
          this.cfg.mailboxAddress
        )}/messages/${encodeURIComponent(msgId)}/$value`,
        { headers }
      );
      if (mimeRes.status === 404 || !mimeRes.ok) continue;

      const rawBuffer = Buffer.from(await mimeRes.arrayBuffer());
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

      const receivedAt = item.receivedDateTime ? new Date(item.receivedDateTime) : new Date();
      if (item.receivedDateTime && item.receivedDateTime >= maxIso) {
        if (item.receivedDateTime > maxIso) {
          maxIso = item.receivedDateTime;
          newSeenIds.clear();
        }
        newSeenIds.add(msgId);
      } else {
        newSeenIds.add(msgId);
      }

      items.push({
        providerMessageId: `m365:${msgId}`,
        rfcMessageId: parsed.messageId?.trim() || headerRecord["message-id"] || null,
        inReplyTo: parsed.inReplyTo?.trim() || headerRecord["in-reply-to"] || null,
        references,
        fromEmail: (fromAddr?.address ?? "").trim().toLowerCase(),
        fromName: fromAddr?.name?.trim() || null,
        toEmail: (toAddr ?? this.cfg.mailboxAddress).trim().toLowerCase(),
        subject: parsed.subject?.trim() || "(no subject)",
        bodyText,
        headers: headerRecord,
        attachments,
        receivedAt,
      });
    }

    return {
      items,
      nextCursor: JSON.stringify({
        sinceIso: maxIso,
        seenIds: Array.from(newSeenIds).slice(-50),
      }),
    };
  }
}
