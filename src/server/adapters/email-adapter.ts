import crypto from "node:crypto";
import nodemailer, { type SendMailOptions } from "nodemailer";
import { lt } from "drizzle-orm";
import { db } from "@/db";
import { emailOutbox } from "@/db/schema";

export type AppEnv = "local" | "staging" | "production";
export type EmailDeliveryMode = "outbox" | "live";

export interface EmailAttachmentPayload {
  filename: string;
  contentType: string;
  buffer: Buffer;
  documentId?: string | null;
}

export interface OutboundEmailPayload {
  outboundMessageId?: string | null;
  rfcMessageId?: string | null;
  to: string;
  from?: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  stopUrl?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  attachment?: EmailAttachmentPayload | null;
}

/**
 * Generates an RFC 5322 Message-ID that we own and store on every outbound email
 * (including test outbox) so inbound replies can be matched by In-Reply-To / References (6b-1a Item 5).
 */
export function generateRfcMessageId(): string {
  const { fromAddress } = getConfiguredSender();
  const domain = fromAddress.split("@")[1]?.trim().toLowerCase() || "mec-one.local";
  return `<mec-one-${crypto.randomUUID()}@${domain}>`;
}

export interface EmailSendResult {
  externalMessageId: string;
  provider: string;
  deliveryMode: EmailDeliveryMode;
  sentAt: Date;
}

export interface InboundEmailMessage {
  externalMessageId: string;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  bodyText: string;
  receivedAt: Date;
  inReplyTo: string | null;
}

/**
 * Distinguishes clear pre-acceptance provider refusals (safe to retry) from
 * timeouts / dropped connections where delivery is uncertain (NEVER auto-retry; alert owner + HoA).
 */
export class EmailSendError extends Error {
  readonly kind: "rejected_before_accept" | "uncertain_delivery";
  constructor(message: string, kind: "rejected_before_accept" | "uncertain_delivery") {
    super(message);
    this.name = "EmailSendError";
    this.kind = kind;
  }
}

/**
 * Milestone 6b-4 rule: live sending is unlocked for local and staging ONLY
 * (when EMAIL_DELIVERY_MODE=live and the recipient is in EMAIL_ALLOWLIST).
 * Production stays locked until school go-live approval.
 */
const PRODUCTION_LIVE_LOCKED_IN_CODE = true;

export function getSmtpConfigFromEnv(): {
  host: string;
  port: number;
  user: string;
  password: string;
  configured: boolean;
} {
  const host = (process.env.SMTP_HOST ?? "smtp.hostinger.com").trim() || "smtp.hostinger.com";
  const rawPort = Number.parseInt((process.env.SMTP_PORT ?? "465").trim(), 10);
  const port = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 465;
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
 * Reads APP_ENV (local | staging | production). NEVER uses NODE_ENV (Item 1).
 * Unknown or missing APP_ENV safely falls back to "local".
 */
export function getAppEnv(): AppEnv {
  const raw = (process.env.APP_ENV ?? "").trim().toLowerCase();
  if (raw === "local" || raw === "staging" || raw === "production") {
    return raw;
  }
  return "local";
}

export interface EmailDeliveryPolicyStatus {
  appEnv: AppEnv;
  configuredProvider: string;
  requestedMode: EmailDeliveryMode;
  effectiveMode: EmailDeliveryMode;
  allowlistEntries: string[];
  wildcardAllowed: boolean;
  liveLockedUntil6b: boolean;
  fromAddress: string;
  fromName: string;
  senderConfiguredForLive: boolean;
  reason: string;
}

/**
 * Item 10: Sender address and display name come from environment settings.
 * Local & staging default to a clearly fake `.invalid` address; live sending
 * refuses to send if EMAIL_FROM_ADDRESS or EMAIL_FROM_NAME is unset or fake.
 */
export function getConfiguredSender(): {
  fromAddress: string;
  fromName: string;
  formattedFrom: string;
  configuredForLive: boolean;
} {
  const rawAddr = (
    process.env.EMAIL_FROM_ADDRESS ??
    process.env.ADMISSIONS_FROM_EMAIL ??
    ""
  ).trim();
  const rawName = (process.env.EMAIL_FROM_NAME ?? "").trim();

  const isFakeOrEmpty =
    !rawAddr ||
    !rawAddr.includes("@") ||
    rawAddr.toLowerCase().endsWith(".invalid") ||
    rawAddr.toLowerCase().endsWith(".local");

  const configuredForLive = !isFakeOrEmpty && rawName.length > 0;

  const fromAddress = rawAddr || "admissions-test@example.invalid";
  const fromName = rawName || "PREMIUM EDUCATIONAL INSTITUTION CRM Test Outbox";
  const safeName = fromName.replace(/[\r\n"]/g, " ").trim();
  const formattedFrom = safeName ? `"${safeName}" <${fromAddress}>` : fromAddress;

  return { fromAddress, fromName, formattedFrom, configuredForLive };
}

/**
 * Sending rules from the server's environment. `testerEmails` is the list kept in Settings; it
 * is added to EMAIL_ALLOWLIST outside production and ignored in production.
 */
export function getEmailDeliveryStatus(testerEmails: string[] = []): EmailDeliveryPolicyStatus {
  const appEnv = getAppEnv();
  const configuredProvider = (process.env.EMAIL_PROVIDER ?? "outbox").trim().toLowerCase();
  const requestedMode: EmailDeliveryMode =
    (process.env.EMAIL_DELIVERY_MODE ?? "outbox").trim().toLowerCase() === "live"
      ? "live"
      : "outbox";
  const sender = getConfiguredSender();

  const rawAllow = (process.env.EMAIL_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const wildcardAllowed = appEnv === "production";
  const serverAllowlist = rawAllow.filter((entry) =>
    entry === "*" ? wildcardAllowed : entry.includes("@")
  );
  const effectiveAllowlist =
    appEnv === "production"
      ? serverAllowlist
      : [...new Set([...serverAllowlist, ...testerEmails.filter((e) => e.includes("@"))])];

  const base = {
    appEnv,
    configuredProvider,
    requestedMode,
    allowlistEntries: effectiveAllowlist,
    wildcardAllowed,
    fromAddress: sender.fromAddress,
    fromName: sender.fromName,
    senderConfiguredForLive: sender.configuredForLive,
  };

  if (appEnv === "production" && PRODUCTION_LIVE_LOCKED_IN_CODE) {
    return {
      ...base,
      effectiveMode: "outbox",
      liveLockedUntil6b: true,
      reason: "Test outbox mode (live sending in production stays locked until school go-live).",
    };
  }

  if (requestedMode !== "live") {
    return {
      ...base,
      effectiveMode: "outbox",
      liveLockedUntil6b: false,
      reason: "Test outbox mode (EMAIL_DELIVERY_MODE is not set to live).",
    };
  }

  if (!sender.configuredForLive) {
    return {
      ...base,
      effectiveMode: "outbox",
      liveLockedUntil6b: false,
      reason:
        "Test outbox mode (EMAIL_FROM_ADDRESS and EMAIL_FROM_NAME must be set to a confirmed school address for live sending).",
    };
  }

  if (
    configuredProvider !== "smtp" &&
    configuredProvider !== "google" &&
    configuredProvider !== "microsoft"
  ) {
    return {
      ...base,
      effectiveMode: "outbox",
      liveLockedUntil6b: false,
      reason: "Test outbox mode (no external provider configured).",
    };
  }

  if (configuredProvider === "smtp" && !getSmtpConfigFromEnv().configured) {
    return {
      ...base,
      effectiveMode: "outbox",
      liveLockedUntil6b: false,
      reason:
        "Test outbox mode (SMTP requires MAILBOX_USER and MAILBOX_PASSWORD in environment settings).",
    };
  }

  if (effectiveAllowlist.length === 0) {
    return {
      ...base,
      effectiveMode: "outbox",
      allowlistEntries: [],
      liveLockedUntil6b: false,
      reason:
        rawAllow.includes("*") && !wildcardAllowed
          ? "Test outbox mode ('*' allowlist is only allowed when APP_ENV=production)."
          : "Test outbox mode (there are no tester emails in Settings > Mailbox).",
    };
  }

  return {
    ...base,
    effectiveMode: "live",
    liveLockedUntil6b: false,
    reason: `Live sending active via ${configuredProvider} (${appEnv}; ${effectiveAllowlist.length} allowlisted ${effectiveAllowlist.length === 1 ? "address" : "addresses"}, others go to test outbox).`,
  };
}

export function isRecipientAllowedForLiveSend(
  toEmail: string,
  status: EmailDeliveryPolicyStatus
): boolean {
  if (status.effectiveMode !== "live") return false;
  const norm = toEmail.trim().toLowerCase();
  if (status.wildcardAllowed && status.allowlistEntries.includes("*")) return true;
  return status.allowlistEntries.includes(norm);
}

export interface EmailProvider {
  readonly name: string;
  sendEmail(payload: OutboundEmailPayload): Promise<EmailSendResult>;
  fetchInboundSince(since: Date): Promise<InboundEmailMessage[]>;
}

/**
 * Safe test outbox driver (default on local & staging).
 * Persists captured emails in `email_outbox` for Super Admin & Head of Admissions to inspect,
 * and prunes entries older than 30 days (Item 16). Never sends real external mail.
 */
export class OutboxEmailProvider implements EmailProvider {
  readonly name = "outbox";

  async sendEmail(payload: OutboundEmailPayload): Promise<EmailSendResult> {
    const sender = getConfiguredSender();
    const fromEmail = payload.from ?? sender.formattedFrom;
    const rfcMessageId = payload.rfcMessageId ?? generateRfcMessageId();

    await db.insert(emailOutbox).values({
      outboundMessageId: payload.outboundMessageId ?? null,
      toEmail: payload.to,
      fromEmail,
      subject: payload.subject,
      bodyText: payload.bodyText,
      bodyHtml: payload.bodyHtml ?? null,
      attachmentDocumentId: payload.attachment?.documentId ?? null,
      attachmentFilename: payload.attachment?.filename ?? null,
      attachmentBytes: payload.attachment?.buffer.length ?? null,
      stopUrl: payload.stopUrl ?? null,
      rfcMessageId,
      inReplyTo: payload.inReplyTo ?? null,
      referencesHeader: payload.references ?? null,
      deliveryMode: "outbox",
    });

    // Prune test outbox entries older than 30 days (Item 16)
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    await db.delete(emailOutbox).where(lt(emailOutbox.createdAt, cutoff));

    return {
      externalMessageId: rfcMessageId,
      provider: this.name,
      deliveryMode: "outbox",
      sentAt: new Date(),
    };
  }

  async fetchInboundSince(): Promise<InboundEmailMessage[]> {
    return [];
  }
}

function buildRawMimeMessage(payload: OutboundEmailPayload, fromEmail: string): string {
  const boundary = `----mec_one_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const rfcMessageId = payload.rfcMessageId ?? generateRfcMessageId();
  const headers: string[] = [
    `From: ${fromEmail}`,
    `To: ${payload.to}`,
    `Subject: ${payload.subject}`,
    `Message-ID: ${rfcMessageId}`,
    `X-MEC-ONE-Outbound: 1`,
    `MIME-Version: 1.0`,
  ];
  if (payload.inReplyTo) headers.push(`In-Reply-To: ${payload.inReplyTo}`);
  if (payload.references) headers.push(`References: ${payload.references}`);

  if (!payload.attachment) {
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const parts = [
      `--${boundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\n\r\n${payload.bodyText}`,
      payload.bodyHtml
        ? `--${boundary}\r\nContent-Type: text/html; charset="UTF-8"\r\n\r\n${payload.bodyHtml}`
        : null,
      `--${boundary}--`,
    ].filter(Boolean);
    return `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`;
  }

  const altBoundary = `${boundary}_alt`;
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  const altParts = [
    `--${altBoundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\n\r\n${payload.bodyText}`,
    payload.bodyHtml
      ? `--${altBoundary}\r\nContent-Type: text/html; charset="UTF-8"\r\n\r\n${payload.bodyHtml}`
      : null,
    `--${altBoundary}--`,
  ].filter(Boolean);

  const b64 = payload.attachment.buffer.toString("base64").replace(/.{1,76}/g, "$&\r\n");
  return [
    headers.join("\r\n"),
    "",
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    "",
    altParts.join("\r\n"),
    `--${boundary}`,
    `Content-Type: ${payload.attachment.contentType}; name="${payload.attachment.filename}"`,
    `Content-Disposition: attachment; filename="${payload.attachment.filename}"`,
    `Content-Transfer-Encoding: base64`,
    "",
    b64,
    `--${boundary}--`,
  ].join("\r\n");
}

/**
 * Google Workspace (Gmail API v1) adapter using Node 22 native fetch.
 * Credentials via env vars only: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN, ADMISSIONS_FROM_EMAIL.
 */
class GoogleWorkspaceEmailProvider implements EmailProvider {
  readonly name = "google";

  private async getAccessToken(): Promise<string> {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    const refreshToken = process.env.GOOGLE_REFRESH_TOKEN;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new EmailSendError(
        "Google Workspace credentials are not configured.",
        "rejected_before_accept"
      );
    }
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!res.ok) {
      throw new EmailSendError(
        `Google OAuth token refresh failed (${res.status}).`,
        "rejected_before_accept"
      );
    }
    const json = (await res.json()) as { access_token?: string };
    if (!json.access_token) {
      throw new EmailSendError("Google OAuth returned no access token.", "rejected_before_accept");
    }
    return json.access_token;
  }

  async sendEmail(payload: OutboundEmailPayload): Promise<EmailSendResult> {
    const sender = getConfiguredSender();
    if (!sender.configuredForLive) {
      throw new EmailSendError(
        "EMAIL_FROM_ADDRESS and EMAIL_FROM_NAME must be configured before live sending.",
        "rejected_before_accept"
      );
    }
    const token = await this.getAccessToken();
    const fromEmail = payload.from ?? sender.formattedFrom;
    const raw = Buffer.from(buildRawMimeMessage(payload, fromEmail), "utf8").toString("base64url");

    let res: Response;
    try {
      res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (err) {
      throw new EmailSendError(
        `Network or timeout error talking to Gmail API: ${err instanceof Error ? err.message : "unknown"}`,
        "uncertain_delivery"
      );
    }

    if (!res.ok) {
      const kind = res.status >= 400 && res.status < 500 ? "rejected_before_accept" : "uncertain_delivery";
      throw new EmailSendError(`Gmail API returned HTTP ${res.status}.`, kind);
    }
    const json = (await res.json()) as { id?: string };
    return {
      externalMessageId: json.id ?? `gmail-${Date.now()}`,
      provider: this.name,
      deliveryMode: "live",
      sentAt: new Date(),
    };
  }

  async fetchInboundSince(): Promise<InboundEmailMessage[]> {
    // Wired in Milestone 6b
    return [];
  }
}

/**
 * Microsoft 365 (Graph API v1.0) adapter using Node 22 native fetch.
 * Credentials via env vars only: MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, ADMISSIONS_FROM_EMAIL.
 */
class Microsoft365EmailProvider implements EmailProvider {
  readonly name = "microsoft";

  private async getAccessToken(): Promise<string> {
    const tenantId = process.env.MS_TENANT_ID;
    const clientId = process.env.MS_CLIENT_ID;
    const clientSecret = process.env.MS_CLIENT_SECRET;
    if (!tenantId || !clientId || !clientSecret) {
      throw new EmailSendError(
        "Microsoft 365 credentials are not configured.",
        "rejected_before_accept"
      );
    }
    const res = await fetch(
      `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          scope: "https://graph.microsoft.com/.default",
          grant_type: "client_credentials",
        }),
      }
    );
    if (!res.ok) {
      throw new EmailSendError(
        `Microsoft token request failed (${res.status}).`,
        "rejected_before_accept"
      );
    }
    const json = (await res.json()) as { access_token?: string };
    if (!json.access_token) {
      throw new EmailSendError("Microsoft OAuth returned no access token.", "rejected_before_accept");
    }
    return json.access_token;
  }

  async sendEmail(payload: OutboundEmailPayload): Promise<EmailSendResult> {
    const sender = getConfiguredSender();
    if (!sender.configuredForLive) {
      throw new EmailSendError(
        "EMAIL_FROM_ADDRESS and EMAIL_FROM_NAME must be configured before live sending.",
        "rejected_before_accept"
      );
    }
    const token = await this.getAccessToken();
    const mailbox = payload.from ?? sender.fromAddress;
    const attachments = payload.attachment
      ? [
          {
            "@odata.type": "#microsoft.graph.fileAttachment",
            name: payload.attachment.filename,
            contentType: payload.attachment.contentType,
            contentBytes: payload.attachment.buffer.toString("base64"),
          },
        ]
      : [];

    let res: Response;
    try {
      res = await fetch(
        `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/sendMail`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            message: {
              subject: payload.subject,
              body: {
                contentType: payload.bodyHtml ? "HTML" : "Text",
                content: payload.bodyHtml ?? payload.bodyText,
              },
              toRecipients: [{ emailAddress: { address: payload.to } }],
              attachments,
            },
            saveToSentItems: true,
          }),
          signal: AbortSignal.timeout(20_000),
        }
      );
    } catch (err) {
      throw new EmailSendError(
        `Network or timeout error talking to Microsoft Graph: ${err instanceof Error ? err.message : "unknown"}`,
        "uncertain_delivery"
      );
    }

    if (!res.ok) {
      const kind = res.status >= 400 && res.status < 500 ? "rejected_before_accept" : "uncertain_delivery";
      throw new EmailSendError(`Microsoft Graph returned HTTP ${res.status}.`, kind);
    }
    return {
      externalMessageId: `msgraph-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      provider: this.name,
      deliveryMode: "live",
      sentAt: new Date(),
    };
  }

  async fetchInboundSince(): Promise<InboundEmailMessage[]> {
    // Wired in Milestone 6b
    return [];
  }
}

function sanitiseSmtpErrorMessage(raw: string, secret?: string): string {
  let msg = raw || "SMTP send error";
  if (secret && secret.length > 0) {
    msg = msg.split(secret).join("[redacted]");
  }
  return msg;
}

/**
 * Classifies nodemailer/SMTP errors into:
 * - `rejected_before_accept` (safe to retry: auth failure, connection refused, DNS failure, or explicit SMTP 4xx/5xx refusal before DATA finished)
 * - `uncertain_delivery` (NEVER auto-retry: socket timeout, dropped connection, or error after DATA may have been sent)
 */
export function classifySmtpError(err: unknown): "rejected_before_accept" | "uncertain_delivery" {
  const e = err as {
    code?: string;
    command?: string;
    responseCode?: number;
    message?: string;
  };
  const code = String(e?.code ?? "").toUpperCase();
  const cmd = String(e?.command ?? "").toUpperCase();
  const respCode = typeof e?.responseCode === "number" ? e.responseCode : 0;

  // Timeouts or dropped connections where the message may already have been accepted -> uncertain
  if (
    code === "ETIMEDOUT" ||
    code === "ESOCKET" ||
    code === "ECONNRESET" ||
    code === "EPIPE" ||
    code === "ERR_STREAM_DESTROYED"
  ) {
    // If it failed specifically on initial connection/greeting/auth BEFORE sending MAIL/DATA,
    // wait: nodemailer sets command="CONN" on connect timeout -> message definitely never left.
    if (cmd === "CONN" || cmd === "AUTH" || cmd === "EHLO" || cmd === "HELO") {
      return "rejected_before_accept";
    }
    return "uncertain_delivery";
  }

  // Clear pre-accept failures
  if (
    code === "EAUTH" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "EENVELOPE"
  ) {
    return "rejected_before_accept";
  }

  // Explicit SMTP server 4xx/5xx refusal (not a timeout/drop)
  if (respCode >= 400 && respCode < 600) {
    return "rejected_before_accept";
  }

  // Anything ambiguous during/after DATA -> uncertain (never auto-retry!)
  return "uncertain_delivery";
}

export interface SmtpTransportLike {
  sendMail(mailOptions: SendMailOptions): Promise<{ messageId?: string }>;
  verify?: () => Promise<boolean | void>;
  close?: () => void;
}

export interface ExplicitSmtpConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  fromAddress?: string;
}

/**
 * Verifies SMTP sign-in without sending any email.
 * TLS certificate verification always stays enabled (`rejectUnauthorized: true`).
 */
export async function verifySmtpConnection(
  cfg: ExplicitSmtpConfig,
  customTransport?: SmtpTransportLike
): Promise<{ ok: boolean; error?: string }> {
  const transport =
    customTransport ??
    (nodemailer.createTransport({
      host: cfg.host,
      port: cfg.port,
      secure: cfg.port === 465,
      requireTLS: cfg.port !== 465,
      auth: { user: cfg.user, pass: cfg.password },
      tls: { rejectUnauthorized: true },
      connectionTimeout: 12_000,
      greetingTimeout: 12_000,
      socketTimeout: 15_000,
    }) as unknown as SmtpTransportLike);

  try {
    if (typeof transport.verify === "function") {
      await transport.verify();
    }
    return { ok: true };
  } catch (err) {
    const raw = err instanceof Error ? err.message : "SMTP sign-in failed";
    return {
      ok: false,
      error: `SMTP sign-in failed (${cfg.host}:${cfg.port}): ${sanitiseSmtpErrorMessage(raw, cfg.password)}`,
    };
  } finally {
    if (!customTransport && typeof transport.close === "function") {
      transport.close();
    }
  }
}

/**
 * SMTP email driver (e.g. Hostinger smtp.hostinger.com:465) using nodemailer.
 * - Reads SMTP_HOST, SMTP_PORT, MAILBOX_USER, MAILBOX_PASSWORD from env OR explicit DB config.
 * - TLS certificate verification ALWAYS stays enabled (`rejectUnauthorized: true`).
 * - Sends proper MIME with UTF-8/non-English support, attachments, Message-ID, In-Reply-To,
 *   References, List-Unsubscribe, and X-MEC-ONE-Outbound headers.
 * - Never logs or exposes MAILBOX_PASSWORD.
 */
export class SmtpEmailProvider implements EmailProvider {
  readonly name = "smtp";
  private readonly customTransport?: SmtpTransportLike;
  private readonly explicitConfig?: ExplicitSmtpConfig;

  constructor(customTransport?: SmtpTransportLike, explicitConfig?: ExplicitSmtpConfig) {
    this.customTransport = customTransport;
    this.explicitConfig = explicitConfig;
  }

  async sendEmail(payload: OutboundEmailPayload): Promise<EmailSendResult> {
    const sender = getConfiguredSender();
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
      : getSmtpConfigFromEnv();

    if (!this.explicitConfig && !sender.configuredForLive) {
      throw new EmailSendError(
        "EMAIL_FROM_ADDRESS and EMAIL_FROM_NAME must be configured before live sending.",
        "rejected_before_accept"
      );
    }

    if (!this.customTransport && !cfg.configured) {
      throw new EmailSendError(
        "SMTP credentials (MAILBOX_USER and MAILBOX_PASSWORD) are not configured.",
        "rejected_before_accept"
      );
    }

    const rfcMessageId = payload.rfcMessageId ?? generateRfcMessageId();
    const fromEmail =
      payload.from ??
      (this.explicitConfig?.fromAddress
        ? `"${sender.fromName.replace(/"/g, "")}" <${this.explicitConfig.fromAddress}>`
        : sender.formattedFrom);

    const headers: Record<string, string> = {
      "X-MEC-ONE-Outbound": "1",
    };
    if (payload.stopUrl) {
      headers["List-Unsubscribe"] = `<${payload.stopUrl}>`;
    }

    const mailOptions: SendMailOptions = {
      from: fromEmail,
      to: payload.to,
      subject: payload.subject,
      text: payload.bodyText,
      html: payload.bodyHtml ?? undefined,
      messageId: rfcMessageId,
      inReplyTo: payload.inReplyTo ?? undefined,
      references: payload.references ?? undefined,
      headers,
      attachments: payload.attachment
        ? [
            {
              filename: payload.attachment.filename,
              content: payload.attachment.buffer,
              contentType: payload.attachment.contentType,
            },
          ]
        : undefined,
    };

    const transport: SmtpTransportLike =
      this.customTransport ??
      nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.port === 465,
        requireTLS: cfg.port !== 465,
        auth: {
          user: cfg.user,
          pass: cfg.password,
        },
        tls: {
          rejectUnauthorized: true,
        },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 25_000,
      });

    try {
      const info = await transport.sendMail(mailOptions);
      return {
        externalMessageId: info?.messageId || rfcMessageId,
        provider: this.name,
        deliveryMode: "live",
        sentAt: new Date(),
      };
    } catch (err) {
      const kind = classifySmtpError(err);
      const rawMsg = err instanceof Error ? err.message : "SMTP send failed";
      throw new EmailSendError(
        `SMTP error (${cfg.host}:${cfg.port}): ${sanitiseSmtpErrorMessage(rawMsg, cfg.password)}`,
        kind
      );
    } finally {
      if (!this.customTransport && typeof transport.close === "function") {
        transport.close();
      }
    }
  }

  async fetchInboundSince(): Promise<InboundEmailMessage[]> {
    return [];
  }
}

export function createSmtpEmailProvider(
  customTransport?: SmtpTransportLike,
  explicitConfig?: ExplicitSmtpConfig
): EmailProvider {
  return new SmtpEmailProvider(customTransport, explicitConfig);
}

// Test hook for automated tests to simulate provider rejections or uncertain timeouts
let testProviderOverride: EmailProvider | null = null;
export function setTestEmailProvider(provider: EmailProvider | null) {
  testProviderOverride = provider;
}
export function getTestEmailProviderOverride(): EmailProvider | null {
  return testProviderOverride;
}

export function getEmailProviderForRecipient(
  toEmail: string,
  status = getEmailDeliveryStatus()
): {
  provider: EmailProvider;
  deliveryMode: EmailDeliveryMode;
} {
  if (testProviderOverride) {
    return { provider: testProviderOverride, deliveryMode: "outbox" };
  }
  if (status.effectiveMode === "live" && isRecipientAllowedForLiveSend(toEmail, status)) {
    if (status.configuredProvider === "smtp") {
      return { provider: new SmtpEmailProvider(), deliveryMode: "live" };
    }
    if (status.configuredProvider === "google") {
      return { provider: new GoogleWorkspaceEmailProvider(), deliveryMode: "live" };
    }
    if (status.configuredProvider === "microsoft") {
      return { provider: new Microsoft365EmailProvider(), deliveryMode: "live" };
    }
  }
  return { provider: new OutboxEmailProvider(), deliveryMode: "outbox" };
}

export function getEmailProvider(): EmailProvider {
  if (testProviderOverride) return testProviderOverride;
  return new OutboxEmailProvider();
}
