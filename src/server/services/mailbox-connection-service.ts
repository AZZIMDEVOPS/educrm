import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mailboxConnections, mailboxSyncState, users } from "@/db/schema";
import { logAudit } from "@/server/services/audit-service";
import type { SessionUser } from "@/server/auth/session";
import { getTesterEmails } from "@/server/services/tester-emails-service";
import { decryptString, encryptString } from "@/server/crypto/file-crypto";
import {
  getEmailDeliveryStatus,
  getEmailProviderForRecipient,
  getTestEmailProviderOverride,
  isRecipientAllowedForLiveSend,
  OutboxEmailProvider,
  SmtpEmailProvider,
  verifySmtpConnection,
  type EmailDeliveryMode,
  type EmailDeliveryPolicyStatus,
  type EmailProvider,
  type SmtpTransportLike,
} from "@/server/adapters/email-adapter";
import {
  getImapConfigFromEnv,
  getInboundMailboxProvider,
  getTestInboundMailboxProviderOverride,
  ImapInboundMailboxProvider,
  verifyImapConnection,
  type ImapClientLike,
  type InboundMailboxProvider,
} from "@/server/adapters/inbound-mailbox-adapter";
import {
  buildGoogleOAuthUrl,
  exchangeGoogleOAuthCode,
  GoogleGmailEmailProvider,
  GoogleGmailInboundProvider,
  testGoogleGmailConnection,
  type FetchLike,
} from "@/server/adapters/google-gmail-adapter";
import {
  MicrosoftGraphEmailProvider,
  MicrosoftGraphInboundProvider,
  testMicrosoftGraphConnection,
} from "@/server/adapters/microsoft-graph-adapter";
import {
  scrubSecrets,
  validateImapPort,
  validatePublicMailHost,
  validateSmtpPort,
  type DnsLookupFn,
} from "@/server/adapters/mailbox-security";

export type MailboxProviderType =
  | "none"
  | "hostinger"
  | "imap_smtp"
  | "google_workspace"
  | "microsoft_365";

export const VALID_MAILBOX_PROVIDERS: readonly MailboxProviderType[] = [
  "none",
  "hostinger",
  "imap_smtp",
  "google_workspace",
  "microsoft_365",
] as const;

export const HOSTINGER_DEFAULTS = {
  imapHost: "imap.hostinger.com",
  imapPort: 993,
  smtpHost: "smtp.hostinger.com",
  smtpPort: 465,
} as const;

export interface SafeMailboxConnectionView {
  provider: MailboxProviderType;
  mailboxAddress: string | null;
  imapHost: string | null;
  imapPort: number | null;
  smtpHost: string | null;
  smtpPort: number | null;
  hasPassword: boolean;
  googleClientId: string | null;
  hasGoogleClientSecret: boolean;
  hasGoogleRefreshToken: boolean;
  googleConnectedEmail: string | null;
  microsoftTenantId: string | null;
  microsoftClientId: string | null;
  hasMicrosoftClientSecret: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
  updatedByEmail: string | null;
  /** Server env-only safety fields (read-only in UI) */
  envSafety: {
    appEnv: string;
    configuredDeliveryMode: string;
    effectiveMode: string;
    /** Everyone who may get real email: the tester emails plus EMAIL_ALLOWLIST. */
    allowlist: string[];
    testerEmails: string[];
    serverAllowlist: string[];
    productionLocked: boolean;
    liveModeNote: string;
  };
  /** Inbound sync state for the active provider */
  syncState: {
    provider: string;
    receivingEnabled: boolean;
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    consecutiveFailures: number;
  };
}

export interface SaveMailboxConnectionInput {
  provider: MailboxProviderType;
  mailboxAddress?: string | null;
  imapHost?: string | null;
  imapPort?: number | null;
  smtpHost?: string | null;
  smtpPort?: number | null;
  /** Leave empty/undefined to keep existing encrypted password */
  password?: string | null;
  googleClientId?: string | null;
  /** Leave empty/undefined to keep existing encrypted Google client secret */
  googleClientSecret?: string | null;
  microsoftTenantId?: string | null;
  microsoftClientId?: string | null;
  /** Leave empty/undefined to keep existing encrypted Microsoft client secret */
  microsoftClientSecret?: string | null;
}

export class MailboxConfigError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "MailboxConfigError";
    this.status = status;
  }
}

function assertSuperAdmin(actor: SessionUser): void {
  if (actor.role !== "super_admin") {
    throw new MailboxConfigError("Only a Super Admin can view or change mailbox settings.", 403);
  }
}

function isValidEmailAddress(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function syncProviderKeyFor(provider: MailboxProviderType): string {
  if (provider === "hostinger" || provider === "imap_smtp") return "imap";
  if (provider === "google_workspace") return "google_workspace";
  if (provider === "microsoft_365") return "microsoft_365";
  return (process.env.INBOUND_MAILBOX_PROVIDER ?? "fake").trim().toLowerCase() || "fake";
}

export async function getPrimaryMailboxRow() {
  const [row] = await db
    .select()
    .from(mailboxConnections)
    .where(eq(mailboxConnections.key, "primary"))
    .limit(1);
  return row ?? null;
}

async function resetInboundCursors(): Promise<void> {
  // Reset cursors for all real inbound providers so receiving starts from NOW
  for (const key of ["imap", "google_workspace", "microsoft_365"]) {
    await db
      .update(mailboxSyncState)
      .set({
        cursor: null,
        lastError: null,
        consecutiveFailures: 0,
        updatedAt: new Date(),
      })
      .where(eq(mailboxSyncState.provider, key));
  }
}

type MailboxRow = NonNullable<Awaited<ReturnType<typeof getPrimaryMailboxRow>>>;

function isMailboxReadyToSend(row: MailboxRow): boolean {
  switch (row.provider) {
    case "none":
      return false;
    case "google_workspace":
      return Boolean(row.googleRefreshTokenEncrypted);
    case "microsoft_365":
      return Boolean(
        row.microsoftTenantId &&
          row.microsoftClientId &&
          row.microsoftClientSecretEncrypted &&
          row.mailboxAddress
      );
    default:
      return Boolean(row.smtpHost && row.mailboxAddress && row.passwordEncrypted);
  }
}

/**
 * Sending rules as they are now, with the tester emails and the mailbox connected in Settings.
 * Every screen that says "live" or "test outbox" must use this.
 */
export async function getCurrentEmailDeliveryStatus(): Promise<EmailDeliveryPolicyStatus> {
  const status = getEmailDeliveryStatus(await getTesterEmails());
  if (status.appEnv === "production" || status.requestedMode !== "live") return status;

  const row = await getPrimaryMailboxRow();
  if (!row || !isMailboxReadyToSend(row)) return status;

  const count = status.allowlistEntries.length;
  return {
    ...status,
    configuredProvider: row.provider,
    fromAddress: row.mailboxAddress ?? row.googleConnectedEmail ?? status.fromAddress,
    effectiveMode: count > 0 ? "live" : "outbox",
    reason:
      count > 0
        ? `Real email goes to ${count} tester ${count === 1 ? "address" : "addresses"}. Everyone else's goes to the test outbox.`
        : "Test outbox mode (there are no tester emails in Settings > Mailbox).",
  };
}

/** Whether incoming email is being read, from the mailbox in Settings or else the server's. */
export async function getInboundSyncStatus(row: MailboxRow | null) {
  const provider = (row?.provider as MailboxProviderType | undefined) ?? "none";
  const syncKey = syncProviderKeyFor(provider);
  const [syncRow] = await db
    .select()
    .from(mailboxSyncState)
    .where(eq(mailboxSyncState.provider, syncKey))
    .limit(1);
  const receivingEnabled =
    row && (provider === "hostinger" || provider === "imap_smtp")
      ? Boolean(row.imapHost && row.mailboxAddress && row.passwordEncrypted)
      : row && provider !== "none"
        ? isMailboxReadyToSend(row)
        : syncKey === "imap" && getImapConfigFromEnv().configured;
  return { syncKey, syncRow, receivingEnabled };
}

export async function getMailboxConnectionForAdmin(
  actor: SessionUser
): Promise<SafeMailboxConnectionView> {
  assertSuperAdmin(actor);
  const row = await getPrimaryMailboxRow();
  const provider = (row?.provider as MailboxProviderType | undefined) ?? "none";

  let updatedByName: string | null = null;
  let updatedByEmail: string | null = null;
  if (row?.updatedById) {
    const [u] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, row.updatedById))
      .limit(1);
    updatedByName = u?.name ?? null;
    updatedByEmail = u?.email ?? null;
  }

  const testerEmails = await getTesterEmails();
  const delivery = await getCurrentEmailDeliveryStatus();

  const { syncKey, syncRow, receivingEnabled } = await getInboundSyncStatus(row);

  return {
    provider,
    mailboxAddress: row?.mailboxAddress ?? null,
    imapHost: row?.imapHost ?? null,
    imapPort: row?.imapPort ?? null,
    smtpHost: row?.smtpHost ?? null,
    smtpPort: row?.smtpPort ?? null,
    hasPassword: Boolean(row?.passwordEncrypted),
    googleClientId: row?.googleClientId ?? null,
    hasGoogleClientSecret: Boolean(row?.googleClientSecretEncrypted),
    hasGoogleRefreshToken: Boolean(row?.googleRefreshTokenEncrypted),
    googleConnectedEmail: row?.googleConnectedEmail ?? null,
    microsoftTenantId: row?.microsoftTenantId ?? null,
    microsoftClientId: row?.microsoftClientId ?? null,
    hasMicrosoftClientSecret: Boolean(row?.microsoftClientSecretEncrypted),
    lastTestedAt: row?.lastTestedAt?.toISOString() ?? null,
    lastTestOk: row?.lastTestOk ?? null,
    lastTestError: row?.lastTestError ?? null,
    updatedAt: row?.updatedAt?.toISOString() ?? null,
    updatedByName,
    updatedByEmail,
    envSafety: {
      appEnv: delivery.appEnv,
      configuredDeliveryMode: delivery.requestedMode,
      effectiveMode: delivery.effectiveMode,
      allowlist: delivery.allowlistEntries,
      testerEmails,
      serverAllowlist: getEmailDeliveryStatus().allowlistEntries,
      productionLocked: delivery.liveLockedUntil6b || delivery.appEnv === "production",
      liveModeNote: delivery.reason,
    },
    syncState: {
      provider: syncKey,
      receivingEnabled,
      lastAttemptAt: syncRow?.lastAttemptAt?.toISOString() ?? null,
      lastSuccessAt: syncRow?.lastSuccessAt?.toISOString() ?? null,
      lastError: syncRow?.lastError ?? null,
      consecutiveFailures: syncRow?.consecutiveFailures ?? 0,
    },
  };
}

/**
 * Saves mailbox connection settings (Super Admin only).
 * - Validates ports (993, 465, 587) and public hostnames (refuses private/local).
 * - Encrypts passwords/secrets with FILE_ENCRYPTION_KEY.
 * - Preserves existing encrypted secrets when left blank on update.
 * - Resets receiving cursor whenever provider or mailbox address changes.
 * - Writes an audit log entry with zero secrets.
 */
export async function saveMailboxConnection(
  input: SaveMailboxConnectionInput,
  actor: SessionUser,
  options?: { dnsLookup?: DnsLookupFn }
): Promise<SafeMailboxConnectionView> {
  assertSuperAdmin(actor);

  if (!VALID_MAILBOX_PROVIDERS.includes(input.provider)) {
    throw new MailboxConfigError("Choose a valid mailbox provider.");
  }

  if (input.provider === "none") {
    return disconnectMailboxConnection(actor);
  }

  const existing = await getPrimaryMailboxRow();
  const prevProvider = existing?.provider ?? "none";
  const prevAddress = (existing?.mailboxAddress ?? "").trim().toLowerCase();

  let mailboxAddress = (input.mailboxAddress ?? "").trim().toLowerCase() || null;
  let imapHost: string | null = null;
  let imapPort: number | null = null;
  let smtpHost: string | null = null;
  let smtpPort: number | null = null;
  let passwordEncrypted = existing?.passwordEncrypted ?? null;
  let googleClientId = existing?.googleClientId ?? null;
  let googleClientSecretEncrypted = existing?.googleClientSecretEncrypted ?? null;
  let googleRefreshTokenEncrypted = existing?.googleRefreshTokenEncrypted ?? null;
  let googleAccessTokenEncrypted = existing?.googleAccessTokenEncrypted ?? null;
  let googleTokenExpiresAt = existing?.googleTokenExpiresAt ?? null;
  let googleConnectedEmail = existing?.googleConnectedEmail ?? null;
  let microsoftTenantId = existing?.microsoftTenantId ?? null;
  let microsoftClientId = existing?.microsoftClientId ?? null;
  let microsoftClientSecretEncrypted = existing?.microsoftClientSecretEncrypted ?? null;

  if (input.provider === "hostinger" || input.provider === "imap_smtp") {
    if (!mailboxAddress || !isValidEmailAddress(mailboxAddress)) {
      throw new MailboxConfigError("Enter a valid mailbox email address.");
    }
    const rawImapHost =
      (input.imapHost ?? "").trim() ||
      (input.provider === "hostinger" ? HOSTINGER_DEFAULTS.imapHost : "");
    const rawSmtpHost =
      (input.smtpHost ?? "").trim() ||
      (input.provider === "hostinger" ? HOSTINGER_DEFAULTS.smtpHost : "");
    const rawImapPort =
      input.imapPort ?? (input.provider === "hostinger" ? HOSTINGER_DEFAULTS.imapPort : 993);
    const rawSmtpPort =
      input.smtpPort ?? (input.provider === "hostinger" ? HOSTINGER_DEFAULTS.smtpPort : 465);

    try {
      imapHost = await validatePublicMailHost(rawImapHost, "IMAP server", {
        dnsLookup: options?.dnsLookup,
      });
      smtpHost = await validatePublicMailHost(rawSmtpHost, "SMTP server", {
        dnsLookup: options?.dnsLookup,
      });
      imapPort = validateImapPort(Number(rawImapPort));
      smtpPort = validateSmtpPort(Number(rawSmtpPort));
    } catch (err) {
      throw new MailboxConfigError(err instanceof Error ? err.message : String(err));
    }

    const newPwd = (input.password ?? "").trim();
    if (newPwd) {
      passwordEncrypted = encryptString(newPwd);
    } else if (!passwordEncrypted || (prevProvider !== "hostinger" && prevProvider !== "imap_smtp")) {
      throw new MailboxConfigError("Enter the mailbox password or app password.");
    } else if (
      imapHost !== existing?.imapHost ||
      smtpHost !== existing?.smtpHost ||
      mailboxAddress !== prevAddress
    ) {
      // Otherwise anyone who can open Settings could send the saved password to their own server.
      throw new MailboxConfigError(
        "You changed the mailbox address or a server, so type the mailbox password again."
      );
    }

    // Clear unrelated provider secrets when switching
    googleClientSecretEncrypted = null;
    googleRefreshTokenEncrypted = null;
    googleAccessTokenEncrypted = null;
    googleTokenExpiresAt = null;
    googleConnectedEmail = null;
    googleClientId = null;
    microsoftTenantId = null;
    microsoftClientId = null;
    microsoftClientSecretEncrypted = null;
  } else if (input.provider === "google_workspace") {
    const cid = (input.googleClientId ?? "").trim();
    if (!cid) {
      throw new MailboxConfigError("Enter the Google OAuth Client ID.");
    }
    googleClientId = cid;

    const newSecret = (input.googleClientSecret ?? "").trim();
    if (newSecret) {
      googleClientSecretEncrypted = encryptString(newSecret);
    } else if (!googleClientSecretEncrypted || prevProvider !== "google_workspace") {
      throw new MailboxConfigError("Enter the Google OAuth Client Secret.");
    }

    if (mailboxAddress && !isValidEmailAddress(mailboxAddress)) {
      throw new MailboxConfigError("Enter a valid Google Workspace email address (or leave it blank to detect on sign-in).");
    }

    // If Client ID changed, clear existing OAuth tokens so admin reconnects
    if (existing?.googleClientId && existing.googleClientId !== cid) {
      googleRefreshTokenEncrypted = null;
      googleAccessTokenEncrypted = null;
      googleTokenExpiresAt = null;
      googleConnectedEmail = null;
    }

    passwordEncrypted = null;
    microsoftTenantId = null;
    microsoftClientId = null;
    microsoftClientSecretEncrypted = null;
  } else if (input.provider === "microsoft_365") {
    if (!mailboxAddress || !isValidEmailAddress(mailboxAddress)) {
      throw new MailboxConfigError("Enter the Microsoft 365 mailbox email address.");
    }
    const tid = (input.microsoftTenantId ?? "").trim();
    const cid = (input.microsoftClientId ?? "").trim();
    if (!tid) throw new MailboxConfigError("Enter the Microsoft Entra Tenant ID.");
    if (!cid) throw new MailboxConfigError("Enter the Microsoft Entra Client ID.");
    microsoftTenantId = tid;
    microsoftClientId = cid;

    const newSecret = (input.microsoftClientSecret ?? "").trim();
    if (newSecret) {
      microsoftClientSecretEncrypted = encryptString(newSecret);
    } else if (!microsoftClientSecretEncrypted || prevProvider !== "microsoft_365") {
      throw new MailboxConfigError("Enter the Microsoft Entra Client Secret.");
    }

    passwordEncrypted = null;
    googleClientId = null;
    googleClientSecretEncrypted = null;
    googleRefreshTokenEncrypted = null;
    googleAccessTokenEncrypted = null;
    googleTokenExpiresAt = null;
    googleConnectedEmail = null;
  }

  const now = new Date();
  const providerOrAddressChanged =
    prevProvider !== input.provider || prevAddress !== (mailboxAddress ?? "");

  await db
    .insert(mailboxConnections)
    .values({
      key: "primary",
      provider: input.provider,
      mailboxAddress,
      imapHost,
      imapPort,
      smtpHost,
      smtpPort,
      passwordEncrypted,
      googleClientId,
      googleClientSecretEncrypted,
      googleRefreshTokenEncrypted,
      googleAccessTokenEncrypted,
      googleTokenExpiresAt,
      googleConnectedEmail,
      microsoftTenantId,
      microsoftClientId,
      microsoftClientSecretEncrypted,
      lastTestedAt: null,
      lastTestOk: null,
      lastTestError: null,
      updatedById: actor.id,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: mailboxConnections.key,
      set: {
        provider: input.provider,
        mailboxAddress,
        imapHost,
        imapPort,
        smtpHost,
        smtpPort,
        passwordEncrypted,
        googleClientId,
        googleClientSecretEncrypted,
        googleRefreshTokenEncrypted,
        googleAccessTokenEncrypted,
        googleTokenExpiresAt,
        googleConnectedEmail,
        microsoftTenantId,
        microsoftClientId,
        microsoftClientSecretEncrypted,
        lastTestedAt: null,
        lastTestOk: null,
        lastTestError: null,
        updatedById: actor.id,
        updatedAt: now,
      },
    });

  if (providerOrAddressChanged) {
    await resetInboundCursors();
  }

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "mailbox_connection_updated",
    entityType: "mailbox_connection",
    afterJson: {
      provider: input.provider,
      mailboxAddress,
      imapHost,
      imapPort,
      smtpHost,
      smtpPort,
      cursorReset: providerOrAddressChanged,
    },
  });

  return getMailboxConnectionForAdmin(actor);
}

/**
 * Disconnects the mailbox and wipes all stored encrypted secrets.
 */
export async function disconnectMailboxConnection(
  actor: SessionUser
): Promise<SafeMailboxConnectionView> {
  assertSuperAdmin(actor);
  const now = new Date();

  await db
    .insert(mailboxConnections)
    .values({
      key: "primary",
      provider: "none",
      mailboxAddress: null,
      imapHost: null,
      imapPort: null,
      smtpHost: null,
      smtpPort: null,
      passwordEncrypted: null,
      googleClientId: null,
      googleClientSecretEncrypted: null,
      googleRefreshTokenEncrypted: null,
      googleAccessTokenEncrypted: null,
      googleTokenExpiresAt: null,
      googleConnectedEmail: null,
      microsoftTenantId: null,
      microsoftClientId: null,
      microsoftClientSecretEncrypted: null,
      lastTestedAt: null,
      lastTestOk: null,
      lastTestError: null,
      updatedById: actor.id,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: mailboxConnections.key,
      set: {
        provider: "none",
        mailboxAddress: null,
        imapHost: null,
        imapPort: null,
        smtpHost: null,
        smtpPort: null,
        passwordEncrypted: null,
        googleClientId: null,
        googleClientSecretEncrypted: null,
        googleRefreshTokenEncrypted: null,
        googleAccessTokenEncrypted: null,
        googleTokenExpiresAt: null,
        googleConnectedEmail: null,
        microsoftTenantId: null,
        microsoftClientId: null,
        microsoftClientSecretEncrypted: null,
        lastTestedAt: null,
        lastTestOk: null,
        lastTestError: null,
        updatedById: actor.id,
        updatedAt: now,
      },
    });

  await resetInboundCursors();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "mailbox_connection_disconnected",
    entityType: "mailbox_connection",
    afterJson: { provider: "none" },
  });

  return getMailboxConnectionForAdmin(actor);
}

/**
 * Builds the Google OAuth consent URL using the saved Google Client ID.
 */
export async function startGoogleWorkspaceOAuth(params: {
  actor: SessionUser;
  redirectUri: string;
  state: string;
}): Promise<string> {
  assertSuperAdmin(params.actor);
  const row = await getPrimaryMailboxRow();
  if (
    !row ||
    row.provider !== "google_workspace" ||
    !row.googleClientId ||
    !row.googleClientSecretEncrypted
  ) {
    throw new MailboxConfigError(
      "Save your Google Client ID and Client Secret first, then click Connect with Google."
    );
  }
  return buildGoogleOAuthUrl({
    clientId: row.googleClientId,
    redirectUri: params.redirectUri,
    state: params.state,
    loginHint: row.mailboxAddress,
  });
}

/**
 * Completes the Google OAuth callback, encrypts and stores tokens, resets sync cursor if address changed.
 */
export async function completeGoogleWorkspaceOAuth(params: {
  actor: SessionUser;
  code: string;
  redirectUri: string;
  fetchImpl?: FetchLike;
}): Promise<SafeMailboxConnectionView> {
  assertSuperAdmin(params.actor);
  const row = await getPrimaryMailboxRow();
  if (
    !row ||
    row.provider !== "google_workspace" ||
    !row.googleClientId ||
    !row.googleClientSecretEncrypted
  ) {
    throw new MailboxConfigError("Google Workspace client credentials are not saved.");
  }

  const clientSecret = decryptString(row.googleClientSecretEncrypted);
  const exchanged = await exchangeGoogleOAuthCode({
    code: params.code,
    clientId: row.googleClientId,
    clientSecret,
    redirectUri: params.redirectUri,
    fetchImpl: params.fetchImpl,
  });

  const prevAddress = (row.mailboxAddress ?? row.googleConnectedEmail ?? "").trim().toLowerCase();
  const addressChanged = prevAddress !== exchanged.emailAddress;

  await db
    .update(mailboxConnections)
    .set({
      mailboxAddress: exchanged.emailAddress,
      googleConnectedEmail: exchanged.emailAddress,
      googleRefreshTokenEncrypted: encryptString(exchanged.refreshToken),
      googleAccessTokenEncrypted: encryptString(exchanged.accessToken),
      googleTokenExpiresAt: exchanged.expiresAt,
      lastTestedAt: new Date(),
      lastTestOk: true,
      lastTestError: null,
      updatedById: params.actor.id,
      updatedAt: new Date(),
    })
    .where(eq(mailboxConnections.key, "primary"));

  if (addressChanged) {
    await resetInboundCursors();
  }

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "mailbox_google_connected",
    entityType: "mailbox_connection",
    afterJson: {
      provider: "google_workspace",
      connectedEmail: exchanged.emailAddress,
      cursorReset: addressChanged,
    },
  });

  return getMailboxConnectionForAdmin(params.actor);
}

/**
 * Tests BOTH sending and receiving sign-in without sending any email.
 */
export async function testMailboxConnection(
  actor: SessionUser,
  overrides?: {
    smtpTransport?: SmtpTransportLike;
    imapClientFactory?: () => ImapClientLike;
    fetchImpl?: FetchLike;
    dnsLookup?: DnsLookupFn;
  }
): Promise<{ ok: boolean; error: string | null; testedAt: string }> {
  assertSuperAdmin(actor);
  const row = await getPrimaryMailboxRow();
  if (!row || row.provider === "none") {
    throw new MailboxConfigError("No mailbox is connected yet. Save a provider first.");
  }

  let ok = false;
  let error: string | null = null;

  if (row.provider === "hostinger" || row.provider === "imap_smtp") {
    if (!row.mailboxAddress || !row.passwordEncrypted || !row.imapHost || !row.smtpHost) {
      throw new MailboxConfigError("Mailbox address, server hosts, and password are required.");
    }
    const password = decryptString(row.passwordEncrypted);
    const imapPort = validateImapPort(row.imapPort ?? 993);
    const smtpPort = validateSmtpPort(row.smtpPort ?? 465);

    try {
      await validatePublicMailHost(row.imapHost, "IMAP server", { dnsLookup: overrides?.dnsLookup });
      await validatePublicMailHost(row.smtpHost, "SMTP server", { dnsLookup: overrides?.dnsLookup });
    } catch (err) {
      ok = false;
      error = err instanceof Error ? err.message : String(err);
    }

    if (!error) {
      const smtpRes = await verifySmtpConnection(
        { host: row.smtpHost, port: smtpPort, user: row.mailboxAddress, password },
        overrides?.smtpTransport
      );
      const imapRes = await verifyImapConnection(
        { host: row.imapHost, port: imapPort, user: row.mailboxAddress, password },
        overrides?.imapClientFactory
      );
      if (smtpRes.ok && imapRes.ok) {
        ok = true;
      } else {
        ok = false;
        const parts = [smtpRes.ok ? null : smtpRes.error, imapRes.ok ? null : imapRes.error].filter(
          Boolean
        );
        error = scrubSecrets(parts.join(" "), [password]);
      }
    }
  } else if (row.provider === "google_workspace") {
    if (
      !row.googleClientId ||
      !row.googleClientSecretEncrypted ||
      !row.googleRefreshTokenEncrypted
    ) {
      throw new MailboxConfigError(
        "Click Connect with Google first before testing the connection."
      );
    }
    const clientSecret = decryptString(row.googleClientSecretEncrypted);
    const refreshToken = decryptString(row.googleRefreshTokenEncrypted);
    const res = await testGoogleGmailConnection({
      clientId: row.googleClientId,
      clientSecret,
      refreshToken,
      mailboxAddress: row.mailboxAddress ?? row.googleConnectedEmail,
      fetchImpl: overrides?.fetchImpl,
      onTokenRefreshed: async ({ accessToken, expiresAt }) => {
        await db
          .update(mailboxConnections)
          .set({
            googleAccessTokenEncrypted: encryptString(accessToken),
            googleTokenExpiresAt: expiresAt,
          })
          .where(eq(mailboxConnections.key, "primary"));
      },
    });
    ok = res.ok;
    error = res.error ?? null;
  } else if (row.provider === "microsoft_365") {
    if (
      !row.microsoftTenantId ||
      !row.microsoftClientId ||
      !row.microsoftClientSecretEncrypted ||
      !row.mailboxAddress
    ) {
      throw new MailboxConfigError(
        "Tenant ID, Client ID, Client Secret, and mailbox address are required."
      );
    }
    const clientSecret = decryptString(row.microsoftClientSecretEncrypted);
    const res = await testMicrosoftGraphConnection({
      tenantId: row.microsoftTenantId,
      clientId: row.microsoftClientId,
      clientSecret,
      mailboxAddress: row.mailboxAddress,
      fetchImpl: overrides?.fetchImpl,
    });
    ok = res.ok;
    error = res.error ?? null;
  }

  const testedAt = new Date();
  await db
    .update(mailboxConnections)
    .set({
      lastTestedAt: testedAt,
      lastTestOk: ok,
      lastTestError: error,
    })
    .where(eq(mailboxConnections.key, "primary"));

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "mailbox_connection_tested",
    entityType: "mailbox_connection",
    afterJson: { provider: row.provider, ok, error: error ? error.slice(0, 200) : null },
  });

  return { ok, error, testedAt: testedAt.toISOString() };
}

/**
 * Builds an active sending EmailProvider from the DB mailbox_connections row.
 * Returns null if no mailbox is configured in DB (`provider === 'none'`).
 */
export async function buildConfiguredEmailProviderFromDb(options?: {
  smtpTransport?: SmtpTransportLike;
  fetchImpl?: FetchLike;
  dnsLookup?: DnsLookupFn;
}): Promise<{ provider: EmailProvider; mailboxAddress: string | null } | null> {
  const row = await getPrimaryMailboxRow();
  if (!row || row.provider === "none") return null;

  if (row.provider === "hostinger" || row.provider === "imap_smtp") {
    if (!row.mailboxAddress || !row.passwordEncrypted || !row.smtpHost) return null;
    await validatePublicMailHost(row.smtpHost, "SMTP server", { dnsLookup: options?.dnsLookup });
    const smtpPort = validateSmtpPort(row.smtpPort ?? 465);
    const password = decryptString(row.passwordEncrypted);
    return {
      provider: new SmtpEmailProvider(options?.smtpTransport, {
        host: row.smtpHost,
        port: smtpPort,
        user: row.mailboxAddress,
        password,
        fromAddress: row.mailboxAddress,
      }),
      mailboxAddress: row.mailboxAddress,
    };
  }

  if (row.provider === "google_workspace") {
    if (
      !row.googleClientId ||
      !row.googleClientSecretEncrypted ||
      !row.googleRefreshTokenEncrypted
    ) {
      return null;
    }
    const clientSecret = decryptString(row.googleClientSecretEncrypted);
    const refreshToken = decryptString(row.googleRefreshTokenEncrypted);
    const accessToken = row.googleAccessTokenEncrypted
      ? decryptString(row.googleAccessTokenEncrypted)
      : null;
    const addr = row.mailboxAddress ?? row.googleConnectedEmail ?? null;
    return {
      provider: new GoogleGmailEmailProvider({
        clientId: row.googleClientId,
        clientSecret,
        refreshToken,
        accessToken,
        tokenExpiresAt: row.googleTokenExpiresAt,
        mailboxAddress: addr,
        fetchImpl: options?.fetchImpl,
        onTokenRefreshed: async ({ accessToken: nextToken, expiresAt }) => {
          await db
            .update(mailboxConnections)
            .set({
              googleAccessTokenEncrypted: encryptString(nextToken),
              googleTokenExpiresAt: expiresAt,
            })
            .where(eq(mailboxConnections.key, "primary"));
        },
      }),
      mailboxAddress: addr,
    };
  }

  if (row.provider === "microsoft_365") {
    if (
      !row.microsoftTenantId ||
      !row.microsoftClientId ||
      !row.microsoftClientSecretEncrypted ||
      !row.mailboxAddress
    ) {
      return null;
    }
    const clientSecret = decryptString(row.microsoftClientSecretEncrypted);
    return {
      provider: new MicrosoftGraphEmailProvider({
        tenantId: row.microsoftTenantId,
        clientId: row.microsoftClientId,
        clientSecret,
        mailboxAddress: row.mailboxAddress,
        fetchImpl: options?.fetchImpl,
      }),
      mailboxAddress: row.mailboxAddress,
    };
  }

  return null;
}

/**
 * Resolves the sending provider for a recipient, combining server env safety
 * (APP_ENV, EMAIL_DELIVERY_MODE, production lock) and the allowed addresses
 * (EMAIL_ALLOWLIST plus the tester emails in Settings) with the
 * DB-configured mailbox connection (or falling back to env / Outbox).
 */
export async function resolveEmailProviderForRecipientAsync(toEmail: string): Promise<{
  provider: EmailProvider;
  deliveryMode: EmailDeliveryMode;
}> {
  const testOverride = getTestEmailProviderOverride();
  if (testOverride) {
    return { provider: testOverride, deliveryMode: "outbox" };
  }

  const status = getEmailDeliveryStatus(await getTesterEmails());
  const normTo = toEmail.trim().toLowerCase();
  const allowlisted =
    status.allowlistEntries.includes(normTo) ||
    (status.wildcardAllowed && status.allowlistEntries.includes("*"));

  if (
    status.appEnv !== "production" &&
    !status.liveLockedUntil6b &&
    status.requestedMode === "live" &&
    allowlisted
  ) {
    const dbConfigured = await buildConfiguredEmailProviderFromDb();
    if (dbConfigured) {
      return { provider: dbConfigured.provider, deliveryMode: "live" };
    }
  }

  if (status.effectiveMode === "live" && isRecipientAllowedForLiveSend(toEmail, status)) {
    return getEmailProviderForRecipient(toEmail, status);
  }

  return { provider: new OutboxEmailProvider(), deliveryMode: "outbox" };
}

/**
 * Resolves the active inbound mailbox provider from DB mailbox_connections,
 * falling back to the env-based provider (`fake` by default) when nothing is configured.
 */
export async function resolveInboundMailboxProviderAsync(options?: {
  imapClientFactory?: () => ImapClientLike;
  fetchImpl?: FetchLike;
  dnsLookup?: DnsLookupFn;
}): Promise<{ provider: InboundMailboxProvider; mailboxAddress: string | null }> {
  const testOverride = getTestInboundMailboxProviderOverride();
  if (testOverride) {
    return { provider: testOverride, mailboxAddress: process.env.MAILBOX_USER?.trim().toLowerCase() ?? null };
  }

  const row = await getPrimaryMailboxRow();
  if (row && row.provider !== "none") {
    if (row.provider === "hostinger" || row.provider === "imap_smtp") {
      if (row.mailboxAddress && row.passwordEncrypted && row.imapHost) {
        await validatePublicMailHost(row.imapHost, "IMAP server", {
          dnsLookup: options?.dnsLookup,
        });
        const imapPort = validateImapPort(row.imapPort ?? 993);
        const password = decryptString(row.passwordEncrypted);
        return {
          provider: new ImapInboundMailboxProvider(options?.imapClientFactory, {
            host: row.imapHost,
            port: imapPort,
            user: row.mailboxAddress,
            password,
          }),
          mailboxAddress: row.mailboxAddress,
        };
      }
    }

    if (row.provider === "google_workspace") {
      if (
        row.googleClientId &&
        row.googleClientSecretEncrypted &&
        row.googleRefreshTokenEncrypted
      ) {
        const clientSecret = decryptString(row.googleClientSecretEncrypted);
        const refreshToken = decryptString(row.googleRefreshTokenEncrypted);
        const accessToken = row.googleAccessTokenEncrypted
          ? decryptString(row.googleAccessTokenEncrypted)
          : null;
        const addr = row.mailboxAddress ?? row.googleConnectedEmail ?? null;
        return {
          provider: new GoogleGmailInboundProvider({
            clientId: row.googleClientId,
            clientSecret,
            refreshToken,
            accessToken,
            tokenExpiresAt: row.googleTokenExpiresAt,
            mailboxAddress: addr,
            fetchImpl: options?.fetchImpl,
            onTokenRefreshed: async ({ accessToken: nextToken, expiresAt }) => {
              await db
                .update(mailboxConnections)
                .set({
                  googleAccessTokenEncrypted: encryptString(nextToken),
                  googleTokenExpiresAt: expiresAt,
                })
                .where(eq(mailboxConnections.key, "primary"));
            },
          }),
          mailboxAddress: addr,
        };
      }
    }

    if (row.provider === "microsoft_365") {
      if (
        row.microsoftTenantId &&
        row.microsoftClientId &&
        row.microsoftClientSecretEncrypted &&
        row.mailboxAddress
      ) {
        const clientSecret = decryptString(row.microsoftClientSecretEncrypted);
        return {
          provider: new MicrosoftGraphInboundProvider({
            tenantId: row.microsoftTenantId,
            clientId: row.microsoftClientId,
            clientSecret,
            mailboxAddress: row.mailboxAddress,
            fetchImpl: options?.fetchImpl,
          }),
          mailboxAddress: row.mailboxAddress,
        };
      }
    }
  }

  return {
    provider: getInboundMailboxProvider(),
    mailboxAddress: process.env.MAILBOX_USER?.trim().toLowerCase() ?? null,
  };
}

/**
 * Sends a single test email ONLY to a tester email in Settings or an address on EMAIL_ALLOWLIST.
 * Production stays locked; requires EMAIL_DELIVERY_MODE=live in server env to send live.
 */
export async function sendMailboxTestEmail(
  toEmailRaw: string,
  actor: SessionUser,
  overrides?: {
    smtpTransport?: SmtpTransportLike;
    fetchImpl?: FetchLike;
    dnsLookup?: DnsLookupFn;
  }
): Promise<{ ok: boolean; provider: string; externalMessageId: string }> {
  assertSuperAdmin(actor);
  const toEmail = toEmailRaw.trim().toLowerCase();
  if (!toEmail || !isValidEmailAddress(toEmail)) {
    throw new MailboxConfigError("Enter a valid recipient email address.");
  }

  const status = getEmailDeliveryStatus(await getTesterEmails());
  if (status.liveLockedUntil6b || status.appEnv === "production") {
    throw new MailboxConfigError(
      "Live sending is locked in production. Test emails cannot be sent from production.",
      403
    );
  }
  const allowlisted = status.allowlistEntries.includes(toEmail);
  if (!allowlisted) {
    throw new MailboxConfigError(
      "Test emails can only go to a tester. Add the address under Tester emails first.",
      400
    );
  }
  if (status.requestedMode !== "live") {
    throw new MailboxConfigError(
      "EMAIL_DELIVERY_MODE is not set to live in the server environment file. Sending is currently in test outbox mode.",
      400
    );
  }

  const configured = await buildConfiguredEmailProviderFromDb(overrides);
  if (!configured) {
    throw new MailboxConfigError("No mailbox is connected yet. Save and connect a provider first.");
  }

  const result = await configured.provider.sendEmail({
    to: toEmail,
    subject: "PREMIUM EDUCATIONAL INSTITUTION CRM mailbox test email",
    bodyText: `This is a test email from PREMIUM EDUCATIONAL INSTITUTION CRM sent by ${actor.name} (${actor.email}) to confirm your connected mailbox can send.\n\nNo family record was touched.`,
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "mailbox_test_email_sent",
    entityType: "mailbox_connection",
    afterJson: {
      provider: configured.provider.name,
      toEmail,
      externalMessageId: result.externalMessageId,
    },
  });

  return {
    ok: true,
    provider: configured.provider.name,
    externalMessageId: result.externalMessageId,
  };
}
