import { asc, inArray, notInArray } from "drizzle-orm";
import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import { db } from "@/db";
import { inboundEmails, testInbox } from "@/db/schema";

export interface InboundRawAttachment {
  filename: string;
  mimeType: string;
  contentBase64: string;
  sizeBytes?: number;
}

export interface InboundRawMessage {
  providerMessageId: string;
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  fromEmail: string;
  fromName: string | null;
  toEmail: string | null;
  subject: string;
  bodyText: string;
  headers: Record<string, string>;
  attachments?: InboundRawAttachment[];
  /** Provider's received timestamp (never the untrusted Date header). */
  receivedAt: Date;
}

export interface InboundMailboxProvider {
  readonly name: string;
  fetchNewMessages(
    cursor: string | null,
    limit: number
  ): Promise<{ items: InboundRawMessage[]; nextCursor: string | null }>;
}

export function getImapConfigFromEnv(): {
  host: string;
  port: number;
  user: string;
  password: string;
  configured: boolean;
} {
  const host = (process.env.IMAP_HOST ?? "imap.hostinger.com").trim() || "imap.hostinger.com";
  const rawPort = Number.parseInt((process.env.IMAP_PORT ?? "993").trim(), 10);
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 993;
  const user = (process.env.MAILBOX_USER ?? "").trim();
  const password = process.env.MAILBOX_PASSWORD ?? "";
  return {
    host,
    port,
    user,
    password,
    configured: Boolean(host && user && password),
  };
}

/**
 * Fake inbox provider backed by the `test_inbox` table.
 * Used for local and staging simulation testing.
 */
class FakeInboundMailboxProvider implements InboundMailboxProvider {
  readonly name = "fake";

  async fetchNewMessages(
    _cursor: string | null,
    limit: number
  ): Promise<{ items: InboundRawMessage[]; nextCursor: string | null }> {
    const terminalRows = await db
      .select({ providerMessageId: inboundEmails.providerMessageId })
      .from(inboundEmails)
      .where(
        inArray(inboundEmails.status, [
          "threaded",
          "new_enquiry",
          "needs_matching",
          "filtered",
          "failed",
          "ignored",
        ])
      );
    const doneIds = terminalRows.map((r) => r.providerMessageId);

    const rows = await db
      .select()
      .from(testInbox)
      .where(doneIds.length > 0 ? notInArray(testInbox.providerMessageId, doneIds) : undefined)
      .orderBy(asc(testInbox.receivedAt), asc(testInbox.id))
      .limit(limit);

    const items: InboundRawMessage[] = rows.map((r) => ({
      providerMessageId: r.providerMessageId,
      rfcMessageId: r.rfcMessageId,
      inReplyTo: r.inReplyTo,
      references: r.referencesHeader ?? [],
      fromEmail: r.fromEmail,
      fromName: r.fromName,
      toEmail: r.toEmail,
      subject: r.subject,
      bodyText: r.bodyText,
      headers: (r.headersJson ?? {}) as Record<string, string>,
      attachments: Array.isArray(r.attachmentsJson) ? r.attachmentsJson : [],
      receivedAt: r.receivedAt,
    }));

    const last = items[items.length - 1];
    return {
      items,
      nextCursor: last ? last.receivedAt.toISOString() : _cursor,
    };
  }
}

export interface ImapCursorState {
  uidValidity: number;
  lastUid: number;
}

export function parseImapCursor(cursor: string | null): ImapCursorState | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(cursor) as Partial<ImapCursorState>;
    if (
      typeof parsed.uidValidity === "number" &&
      Number.isFinite(parsed.uidValidity) &&
      typeof parsed.lastUid === "number" &&
      Number.isFinite(parsed.lastUid) &&
      parsed.lastUid >= 0
    ) {
      return { uidValidity: parsed.uidValidity, lastUid: parsed.lastUid };
    }
    return null;
  } catch {
    return null;
  }
}

export interface ImapFetchedRaw {
  uid: number;
  source?: Buffer;
  internalDate?: Date | string;
}

export interface ImapClientLike {
  mailbox: { uidValidity?: bigint | number; uidNext?: number } | false | null;
  connect(): Promise<void>;
  getMailboxLock(
    path: string,
    options?: { readOnly?: boolean }
  ): Promise<{ release: () => void }>;
  fetch(
    range: string,
    query: { uid?: boolean; source?: boolean; internalDate?: boolean },
    options?: { uid?: boolean }
  ): AsyncIterable<ImapFetchedRaw>;
  logout(): Promise<void>;
  close?: () => void;
}

function sanitiseImapError(err: unknown, secret?: string): string {
  let msg = err instanceof Error ? err.message : "IMAP sync error";
  if (secret && secret.length > 0) {
    msg = msg.split(secret).join("[redacted]");
  }
  return msg;
}

function extractFirstAddress(
  addrObj: AddressObject | AddressObject[] | undefined
): { address: string; name: string | null } {
  if (!addrObj) return { address: "", name: null };
  const list = Array.isArray(addrObj) ? addrObj : [addrObj];
  for (const item of list) {
    const first = item.value?.[0];
    if (first?.address) {
      return {
        address: first.address.trim(),
        name: first.name?.trim() || null,
      };
    }
  }
  return { address: "", name: null };
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/\r?\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function flattenParsedHeaders(parsed: ParsedMail): Record<string, string> {
  const out: Record<string, string> = {};
  if (!parsed.headers) return out;
  for (const [k, v] of parsed.headers.entries()) {
    const key = k.toLowerCase();
    if (typeof v === "string") {
      out[key] = v;
    } else if (Array.isArray(v)) {
      out[key] = v.map(String).join(", ");
    } else if (v && typeof v === "object") {
      if ("text" in v && typeof (v as { text?: unknown }).text === "string") {
        out[key] = (v as { text: string }).text;
      } else if ("value" in v && typeof (v as { value?: unknown }).value === "string") {
        out[key] = (v as { value: string }).value;
      }
    }
  }
  return out;
}

/**
 * Read-only IMAP mailbox provider (Hostinger imap.hostinger.com:993) using imapflow + mailparser.
 * - Opens INBOX strictly in read-only mode (EXAMINE): NEVER deletes, moves, or marks messages as seen.
 * - Tracks IMAP UID + UIDVALIDITY in `mailbox_sync_state.cursor`.
 * - On first connection (null cursor), starts from now (uidNext - 1) and does NOT import old mail.
 * - On UIDVALIDITY change, resets cleanly to now so stale UIDs are never misread.
 * - TLS verification stays enabled (`rejectUnauthorized: true`).
 * - Never logs or exposes MAILBOX_PASSWORD.
 */
export interface ExplicitImapConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

/**
 * Verifies IMAP sign-in and read-only INBOX access without reading or modifying any mail.
 */
export async function verifyImapConnection(
  cfg: ExplicitImapConfig,
  clientFactory?: () => ImapClientLike
): Promise<{ ok: boolean; error?: string }> {
  const client: ImapClientLike = clientFactory
    ? clientFactory()
    : (new ImapFlow({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.port === 993,
        auth: { user: cfg.user, pass: cfg.password },
        tls: { rejectUnauthorized: true },
        logger: false,
      }) as unknown as ImapClientLike);

  let lock: { release: () => void } | null = null;
  try {
    await client.connect();
    lock = await client.getMailboxLock("INBOX", { readOnly: true });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `IMAP sign-in failed (${cfg.host}:${cfg.port}): ${sanitiseImapError(err, cfg.password)}`,
    };
  } finally {
    try {
      lock?.release();
    } catch {
      // ignore
    }
    try {
      await client.logout();
    } catch {
      try {
        client.close?.();
      } catch {
        // ignore
      }
    }
  }
}

export class ImapInboundMailboxProvider implements InboundMailboxProvider {
  readonly name = "imap";
  private readonly clientFactory?: () => ImapClientLike;
  private readonly explicitConfig?: ExplicitImapConfig;

  constructor(clientFactory?: () => ImapClientLike, explicitConfig?: ExplicitImapConfig) {
    this.clientFactory = clientFactory;
    this.explicitConfig = explicitConfig;
  }

  async fetchNewMessages(
    cursor: string | null,
    limit: number
  ): Promise<{ items: InboundRawMessage[]; nextCursor: string | null }> {
    const cfg = this.explicitConfig
      ? {
          host: this.explicitConfig.host,
          port: this.explicitConfig.port,
          user: this.explicitConfig.user,
          password: this.explicitConfig.password,
          configured: Boolean(
            this.explicitConfig.host &&
              this.explicitConfig.user &&
              this.explicitConfig.password
          ),
        }
      : getImapConfigFromEnv();
    if (!this.clientFactory && !cfg.configured) {
      throw new Error(
        "IMAP mailbox credentials (MAILBOX_USER and MAILBOX_PASSWORD) are not configured."
      );
    }

    const client: ImapClientLike = this.clientFactory
      ? this.clientFactory()
      : (new ImapFlow({
          host: cfg.host,
          port: cfg.port,
          secure: cfg.port === 993,
          auth: {
            user: cfg.user,
            pass: cfg.password,
          },
          tls: {
            rejectUnauthorized: true,
          },
          logger: false,
        }) as unknown as ImapClientLike);

    let lock: { release: () => void } | null = null;
    try {
      await client.connect();
      // Read-only lock (IMAP EXAMINE): NEVER marks \Seen, NEVER deletes or moves mail
      lock = await client.getMailboxLock("INBOX", { readOnly: true });

      const mbox = client.mailbox;
      const currentUidValidity = mbox && mbox.uidValidity ? Number(mbox.uidValidity) : 1;
      const uidNext = mbox && typeof mbox.uidNext === "number" ? mbox.uidNext : 1;
      const nowHighWaterUid = Math.max(0, uidNext - 1);

      const saved = parseImapCursor(cursor);

      // First connection OR UIDVALIDITY changed -> start from NOW (never import old mail)
      if (!saved || saved.uidValidity !== currentUidValidity) {
        return {
          items: [],
          nextCursor: JSON.stringify({
            uidValidity: currentUidValidity,
            lastUid: nowHighWaterUid,
          }),
        };
      }

      // Nothing newer than saved.lastUid
      if (uidNext <= saved.lastUid + 1) {
        return {
          items: [],
          nextCursor: JSON.stringify(saved),
        };
      }

      const rawFetched: ImapFetchedRaw[] = [];
      const range = `${saved.lastUid + 1}:*`;
      for await (const msg of client.fetch(
        range,
        { uid: true, source: true, internalDate: true },
        { uid: true }
      )) {
        if (typeof msg.uid === "number" && msg.uid > saved.lastUid) {
          rawFetched.push(msg);
        }
      }

      rawFetched.sort((a, b) => a.uid - b.uid);
      const batch = rawFetched.slice(0, Math.max(1, limit));

      const items: InboundRawMessage[] = [];
      let maxUid = saved.lastUid;

      for (const raw of batch) {
        if (raw.uid > maxUid) maxUid = raw.uid;
        if (!raw.source) continue;

        const parsed = await simpleParser(raw.source);
        const fromInfo = extractFirstAddress(parsed.from);
        const toInfo = extractFirstAddress(parsed.to);

        const refsRaw = parsed.references;
        const references = Array.isArray(refsRaw)
          ? refsRaw.map((r) => String(r).trim()).filter(Boolean)
          : typeof refsRaw === "string" && refsRaw.trim()
            ? refsRaw.trim().split(/\s+/).filter(Boolean)
            : [];

        const bodyText =
          (parsed.text && parsed.text.trim()) ||
          (typeof parsed.html === "string" ? stripHtmlToPlainText(parsed.html) : "") ||
          "";

        const receivedAt =
          raw.internalDate instanceof Date
            ? raw.internalDate
            : typeof raw.internalDate === "string"
              ? new Date(raw.internalDate)
              : new Date();

        const attachments: InboundRawAttachment[] = (parsed.attachments ?? []).map((att) => ({
          filename: att.filename || "attachment",
          mimeType: att.contentType || "application/octet-stream",
          contentBase64: att.content.toString("base64"),
          sizeBytes: att.size ?? att.content.length,
        }));

        items.push({
          providerMessageId: `imap:${currentUidValidity}:${raw.uid}`,
          rfcMessageId: parsed.messageId?.trim() || null,
          inReplyTo: parsed.inReplyTo?.trim() || null,
          references,
          fromEmail: fromInfo.address,
          fromName: fromInfo.name,
          toEmail: toInfo.address || null,
          subject: parsed.subject?.trim() || "(no subject)",
          bodyText,
          headers: flattenParsedHeaders(parsed),
          attachments,
          receivedAt: Number.isNaN(receivedAt.getTime()) ? new Date() : receivedAt,
        });
      }

      return {
        items,
        nextCursor: JSON.stringify({
          uidValidity: currentUidValidity,
          lastUid: maxUid,
        }),
      };
    } catch (err) {
      throw new Error(
        `IMAP error (${cfg.host}:${cfg.port}): ${sanitiseImapError(err, cfg.password)}`
      );
    } finally {
      try {
        lock?.release();
      } catch {
        // ignore release errors
      }
      try {
        await client.logout();
      } catch {
        try {
          client.close?.();
        } catch {
          // ignore close errors
        }
      }
    }
  }
}

export function createImapInboundMailboxProvider(
  clientFactory?: () => ImapClientLike,
  explicitConfig?: ExplicitImapConfig
): InboundMailboxProvider {
  return new ImapInboundMailboxProvider(clientFactory, explicitConfig);
}

let testInboundProviderOverride: InboundMailboxProvider | null = null;
export function setTestInboundMailboxProvider(provider: InboundMailboxProvider | null) {
  testInboundProviderOverride = provider;
}
export function getTestInboundMailboxProviderOverride(): InboundMailboxProvider | null {
  return testInboundProviderOverride;
}

/**
 * Returns the configured inbound mailbox provider (`fake` or `imap`).
 * Refuses unknown providers (e.g. `google` / `microsoft`) until those drivers exist.
 */
export function getInboundMailboxProvider(): InboundMailboxProvider {
  if (testInboundProviderOverride) return testInboundProviderOverride;
  const configured = (process.env.INBOUND_MAILBOX_PROVIDER ?? "fake").trim().toLowerCase();
  if (configured === "fake") {
    return new FakeInboundMailboxProvider();
  }
  if (configured === "imap") {
    return new ImapInboundMailboxProvider();
  }
  throw new Error(
    `Inbound mailbox provider "${configured}" is not enabled. Use "fake" or "imap".`
  );
}
