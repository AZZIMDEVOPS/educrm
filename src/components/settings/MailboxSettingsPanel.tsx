"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, Mail, Plug, Send, ShieldAlert, Trash2 } from "lucide-react";
import { Button, Card, Input, Select, Skeleton, StatusPill } from "@/components/ui/primitives";
import { TesterEmailsCard } from "./TesterEmailsCard";
import { formatDateTimeNairobi } from "@/lib/format";

type ProviderChoice = "hostinger" | "imap_smtp" | "google_workspace" | "microsoft_365";

interface MailboxConnectionView {
  provider: "none" | ProviderChoice;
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
  envSafety: {
    appEnv: string;
    configuredDeliveryMode: string;
    effectiveMode: string;
    allowlist: string[];
    testerEmails: string[];
    serverAllowlist: string[];
    productionLocked: boolean;
    liveModeNote: string;
  };
  syncState: {
    provider: string;
    receivingEnabled: boolean;
    lastAttemptAt: string | null;
    lastSuccessAt: string | null;
    lastError: string | null;
    consecutiveFailures: number;
  };
}

const PROVIDER_LABELS: Record<ProviderChoice, string> = {
  hostinger: "Hostinger",
  imap_smtp: "Other IMAP/SMTP",
  google_workspace: "Google Workspace",
  microsoft_365: "Microsoft 365",
};

export function MailboxSettingsPanel({
  oauthNotice,
}: {
  oauthNotice?: { type: "ok" | "err"; text: string } | null;
}) {
  const [loading, setLoading] = useState(true);
  const [conn, setConn] = useState<MailboxConnectionView | null>(null);
  const [googleRedirectUri, setGoogleRedirectUri] = useState("");
  const [provider, setProvider] = useState<ProviderChoice>("hostinger");

  // Form fields
  const [mailboxAddress, setMailboxAddress] = useState("");
  const [imapHost, setImapHost] = useState("imap.hostinger.com");
  const [imapPort, setImapPort] = useState("993");
  const [smtpHost, setSmtpHost] = useState("smtp.hostinger.com");
  const [smtpPort, setSmtpPort] = useState("465");
  const [password, setPassword] = useState("");

  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");

  const [msTenantId, setMsTenantId] = useState("");
  const [msClientId, setMsClientId] = useState("");
  const [msClientSecret, setMsClientSecret] = useState("");

  // Actions state
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [testEmailTo, setTestEmailTo] = useState("");
  const [copiedRedirect, setCopiedRedirect] = useState(false);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; text: string } | null>(
    oauthNotice ?? null
  );

  const hydrateFromView = useCallback((c: MailboxConnectionView) => {
    setConn(c);
    if (c.provider !== "none") {
      setProvider(c.provider);
    }
    setMailboxAddress(c.mailboxAddress ?? "");
    if (c.provider === "hostinger") {
      setImapHost(c.imapHost ?? "imap.hostinger.com");
      setImapPort(String(c.imapPort ?? 993));
      setSmtpHost(c.smtpHost ?? "smtp.hostinger.com");
      setSmtpPort(String(c.smtpPort ?? 465));
    } else if (c.provider === "imap_smtp") {
      setImapHost(c.imapHost ?? "");
      setImapPort(String(c.imapPort ?? 993));
      setSmtpHost(c.smtpHost ?? "");
      setSmtpPort(String(c.smtpPort ?? 465));
    }
    setGoogleClientId(c.googleClientId ?? "");
    setMsTenantId(c.microsoftTenantId ?? "");
    setMsClientId(c.microsoftClientId ?? "");
    // Never prefill secrets
    setPassword("");
    setGoogleClientSecret("");
    setMsClientSecret("");
    setTestEmailTo((current) => current || (c.envSafety.allowlist[0] ?? ""));
  }, []);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/settings/mailbox");
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not load mailbox settings." });
        return;
      }
      setGoogleRedirectUri(data.googleRedirectUri ?? "");
      if (data.connection) {
        hydrateFromView(data.connection);
      }
    } finally {
      setLoading(false);
    }
  }, [hydrateFromView]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  function handleSelectProvider(next: ProviderChoice) {
    setProvider(next);
    setBanner(null);
    if (next === "hostinger") {
      setImapHost((v) => v || "imap.hostinger.com");
      setImapPort("993");
      setSmtpHost((v) => v || "smtp.hostinger.com");
      setSmtpPort("465");
    } else if (next === "imap_smtp") {
      if (imapHost === "imap.hostinger.com") setImapHost("");
      if (smtpHost === "smtp.hostinger.com") setSmtpHost("");
      setImapPort("993");
      setSmtpPort("465");
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        provider,
        mailboxAddress: mailboxAddress.trim() || null,
      };
      if (provider === "hostinger" || provider === "imap_smtp") {
        payload.imapHost = imapHost.trim();
        payload.imapPort = Number(imapPort);
        payload.smtpHost = smtpHost.trim();
        payload.smtpPort = Number(smtpPort);
        if (password.trim()) payload.password = password.trim();
      } else if (provider === "google_workspace") {
        payload.googleClientId = googleClientId.trim();
        if (googleClientSecret.trim()) payload.googleClientSecret = googleClientSecret.trim();
      } else if (provider === "microsoft_365") {
        payload.microsoftTenantId = msTenantId.trim();
        payload.microsoftClientId = msClientId.trim();
        if (msClientSecret.trim()) payload.microsoftClientSecret = msClientSecret.trim();
      }

      const res = await fetch("/api/settings/mailbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not save mailbox settings." });
        return;
      }
      if (data.connection) hydrateFromView(data.connection);
      setBanner({
        type: "ok",
        text:
          provider === "google_workspace" && !data.connection?.hasGoogleRefreshToken
            ? "Google Client ID and secret saved. Now click Connect with Google to finish sign-in."
            : "Mailbox settings saved. Run Test connection to verify sending and receiving.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setBanner(null);
    setTesting(true);
    try {
      const res = await fetch("/api/settings/mailbox/test", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Connection test failed." });
        return;
      }
      if (data.ok) {
        setBanner({
          type: "ok",
          text: "Connection succeeded for both sending and receiving. No email was sent.",
        });
      } else {
        setBanner({
          type: "err",
          text: data.error ?? "Could not sign in to the mailbox.",
        });
      }
      await loadSettings();
    } finally {
      setTesting(false);
    }
  }

  async function handleSendTestEmail(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSendingTest(true);
    try {
      const res = await fetch("/api/settings/mailbox/test-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toEmail: testEmailTo.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not send test email." });
        return;
      }
      setBanner({
        type: "ok",
        text: `Test email sent to ${testEmailTo.trim()} via ${data.provider}.`,
      });
    } finally {
      setSendingTest(false);
    }
  }

  async function handleDisconnect() {
    setBanner(null);
    setDisconnecting(true);
    try {
      const res = await fetch("/api/settings/mailbox/disconnect", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setBanner({ type: "err", text: data.error ?? "Could not disconnect mailbox." });
        return;
      }
      setConfirmDisconnect(false);
      if (data.connection) hydrateFromView(data.connection);
      setBanner({
        type: "ok",
        text: "Mailbox disconnected and all stored secrets removed. PREMIUM EDUCATIONAL INSTITUTION CRM is back on the test outbox and fake inbox.",
      });
    } finally {
      setDisconnecting(false);
    }
  }

  async function handleCopyRedirect() {
    if (!googleRedirectUri) return;
    try {
      await navigator.clipboard.writeText(googleRedirectUri);
      setCopiedRedirect(true);
      setTimeout(() => setCopiedRedirect(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  if (loading) {
    return (
      <Card>
        <Skeleton className="h-8 w-64 mb-4" />
        <Skeleton className="h-40 w-full" />
      </Card>
    );
  }

  const isConnected = conn && conn.provider !== "none";
  const allowlist = conn?.envSafety.allowlist ?? [];
  const sampleMailbox = mailboxAddress.trim() || "admissions@school.ac.ke";
  const sampleClientId = msClientId.trim() || "<Your-Entra-App-Client-ID>";

  return (
    <div className="flex flex-col gap-5">
      {banner && (
        <div
          role="status"
          className={`px-4 py-3 rounded-[10px] text-[13px] border ${
            banner.type === "ok"
              ? "bg-[#E6F4EC] text-[#17613F] border-[#B7DEC7]"
              : "bg-[#FDECEA] text-[#C4251D] border-[#F3C4C0]"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Server safety card (read-only env controls) */}
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
          <div>
            <h2 className="text-[17px] leading-[24px] font-semibold m-0">
              Admissions mailbox &amp; sending safety
            </h2>
            <p className="text-[13px] text-[#777777] mt-0.5 m-0">
              Choose the school&apos;s mailbox here. Passwords, client secrets, and tokens are
              encrypted with <code className="text-[12px]">FILE_ENCRYPTION_KEY</code> and never
              shown back to the browser.
            </p>
          </div>
          <StatusPill
            tone={isConnected ? "done" : "on_track"}
            label={
              isConnected
                ? `Configured: ${PROVIDER_LABELS[conn.provider as ProviderChoice]}`
                : "Not connected (test outbox)"
            }
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-3.5 rounded-[10px] bg-[#F3ECFD] border border-[#E8E8ED] text-[13px]">
          <div>
            <div className="text-[#777777] text-[12px]">Environment (APP_ENV)</div>
            <div className="font-semibold text-[#1D1D1F] mt-0.5">{conn?.envSafety.appEnv ?? "local"}</div>
          </div>
          <div>
            <div className="text-[#777777] text-[12px]">Sending mode (server env only)</div>
            <div className="font-semibold text-[#1D1D1F] mt-0.5">
              {conn?.envSafety.effectiveMode === "live"
                ? "Live (tester emails only)"
                : "Test outbox"}
              {conn?.envSafety.productionLocked && (
                <span className="ml-1.5 text-[12px] text-[#C4251D] font-normal">
                  (Production locked)
                </span>
              )}
            </div>
          </div>
          <div>
            <div className="text-[#777777] text-[12px]">Receiving status</div>
            <div className="font-semibold text-[#1D1D1F] mt-0.5">
              {conn?.syncState.receivingEnabled ? "On" : "Off (fake inbox)"}
              {conn?.syncState.lastSuccessAt && (
                <span className="block text-[12px] font-normal text-[#777777]">
                  Last check: {formatDateTimeNairobi(conn.syncState.lastSuccessAt)}
                </span>
              )}
            </div>
          </div>
          <div>
            <div className="text-[#777777] text-[12px]">Tester emails</div>
            <div className="font-medium text-[#1D1D1F] mt-0.5 break-all">
              {allowlist.length > 0 ? allowlist.length : "None yet"}
            </div>
          </div>
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#777777]">
          <span>
            <ShieldAlert className="w-3.5 h-3.5 inline mr-1 -mt-0.5" />
            The sending mode (<code>EMAIL_DELIVERY_MODE</code>) can only be changed in the
            server&apos;s <code>.env</code> file. With nothing connected, all mail stays in
            the test outbox and fake inbox.
          </span>
          {conn?.updatedAt && (
            <span>
              Last updated {formatDateTimeNairobi(conn.updatedAt)}
              {conn.updatedByName ? ` by ${conn.updatedByName}` : ""}
            </span>
          )}
        </div>

        {conn?.syncState.lastError && (
          <div className="mt-3 px-3.5 py-2.5 rounded-[8px] bg-[#FDECEA] text-[#C4251D] text-[13px]">
            <strong>Last receiving error:</strong> {conn.syncState.lastError}
          </div>
        )}
      </Card>

      {/* Provider setup form */}
      <Card>
        <h3 className="text-[16px] font-semibold m-0 mb-3">1. Choose and configure mailbox</h3>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-5">
          {(Object.keys(PROVIDER_LABELS) as ProviderChoice[]).map((key) => {
            const active = provider === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectProvider(key)}
                className={`min-h-[44px] px-3 py-2 rounded-[8px] text-[13px] font-medium border cursor-pointer transition-colors text-left ${
                  active
                    ? "bg-[#7720E9] text-white border-[#7720E9]"
                    : "bg-white text-[#1D1D1F] border-[#D2D2DA] hover:bg-[#F3ECFD]"
                }`}
              >
                {PROVIDER_LABELS[key]}
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSave} className="flex flex-col gap-4 max-w-[680px]">
          {/* HOSTINGER & OTHER IMAP/SMTP */}
          {(provider === "hostinger" || provider === "imap_smtp") && (
            <>
              <p className="text-[13px] text-[#777777] m-0">
                {provider === "hostinger"
                  ? "Hostinger IMAP and SMTP settings are prefilled below and can be edited if needed. TLS is required."
                  : "Connect any public IMAP/SMTP mailbox (including a Google Workspace or Gmail App Password). TLS is required, ports 993 (IMAP) and 465 or 587 (SMTP) only, and private or local server addresses are refused."}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="mb-address" className="block text-[13px] font-medium mb-1">
                    Mailbox email address
                  </label>
                  <Input
                    id="mb-address"
                    type="email"
                    required
                    placeholder="admissions@school.ac.ke"
                    value={mailboxAddress}
                    onChange={(e) => setMailboxAddress(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="mb-password" className="block text-[13px] font-medium mb-1">
                    Password or app password{" "}
                    {conn?.hasPassword && (conn.provider === "hostinger" || conn.provider === "imap_smtp") && (
                      <span className="ml-1 px-1.5 py-0.5 rounded bg-[#E6F4EC] text-[#17613F] text-[11px] font-semibold">
                        saved
                      </span>
                    )}
                  </label>
                  <Input
                    id="mb-password"
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      conn?.hasPassword && (conn.provider === "hostinger" || conn.provider === "imap_smtp")
                        ? "Saved — leave blank to keep current password"
                        : "Enter mailbox password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="mb-imap-host" className="block text-[13px] font-medium mb-1">
                    IMAP server (receiving)
                  </label>
                  <Input
                    id="mb-imap-host"
                    required
                    placeholder="imap.hostinger.com"
                    value={imapHost}
                    onChange={(e) => setImapHost(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="mb-imap-port" className="block text-[13px] font-medium mb-1">
                    IMAP port (TLS)
                  </label>
                  <Select
                    id="mb-imap-port"
                    value={imapPort}
                    onChange={(e) => setImapPort(e.target.value)}
                  >
                    <option value="993">993 (TLS)</option>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="mb-smtp-host" className="block text-[13px] font-medium mb-1">
                    SMTP server (sending)
                  </label>
                  <Input
                    id="mb-smtp-host"
                    required
                    placeholder="smtp.hostinger.com"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="mb-smtp-port" className="block text-[13px] font-medium mb-1">
                    SMTP port (TLS)
                  </label>
                  <Select
                    id="mb-smtp-port"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                  >
                    <option value="465">465 (SSL/TLS)</option>
                    <option value="587">587 (STARTTLS)</option>
                  </Select>
                </div>
              </div>
            </>
          )}

          {/* GOOGLE WORKSPACE */}
          {provider === "google_workspace" && (
            <>
              <div className="p-3.5 rounded-[10px] bg-[#EDF2FC] border border-[#C7D7F5] text-[13px] text-[#1D1D1F] flex flex-col gap-2">
                <div>
                  <strong>Google Cloud setup (Internal Workspace app):</strong> Create an OAuth 2.0
                  Web Application client inside the school&apos;s own Google Workspace with user
                  type set to <strong>Internal</strong> (no Google verification needed for your own
                  domain), enable the <strong>Gmail API</strong>, and add this exact redirect URI:
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="px-2.5 py-1.5 rounded bg-white border border-[#D2D2DA] text-[12px] break-all">
                    {googleRedirectUri}
                  </code>
                  <Button type="button" variant="secondary" onClick={handleCopyRedirect}>
                    <Copy className="w-3.5 h-3.5" />
                    {copiedRedirect ? "Copied" : "Copy"}
                  </Button>
                </div>
                <div className="text-[12px] text-[#777777]">
                  Scopes requested: <code>gmail.send</code> and <code>gmail.readonly</code>. You can
                  also connect a Google Workspace mailbox with an App Password using{" "}
                  <strong>Other IMAP/SMTP</strong> (<code>imap.gmail.com:993</code> and{" "}
                  <code>smtp.gmail.com:465</code>).
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="mb-g-cid" className="block text-[13px] font-medium mb-1">
                    Google OAuth Client ID
                  </label>
                  <Input
                    id="mb-g-cid"
                    required
                    placeholder="1234567890-abc.apps.googleusercontent.com"
                    value={googleClientId}
                    onChange={(e) => setGoogleClientId(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="mb-g-secret" className="block text-[13px] font-medium mb-1">
                    Google OAuth Client Secret{" "}
                    {conn?.hasGoogleClientSecret && (
                      <span className="ml-1 px-1.5 py-0.5 rounded bg-[#E6F4EC] text-[#17613F] text-[11px] font-semibold">
                        saved
                      </span>
                    )}
                  </label>
                  <Input
                    id="mb-g-secret"
                    type="password"
                    autoComplete="new-password"
                    placeholder={
                      conn?.hasGoogleClientSecret
                        ? "Saved — leave blank to keep current secret"
                        : "Enter Google Client Secret"
                    }
                    value={googleClientSecret}
                    onChange={(e) => setGoogleClientSecret(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="mb-g-email" className="block text-[13px] font-medium mb-1">
                  Admissions mailbox address (optional hint)
                </label>
                <Input
                  id="mb-g-email"
                  type="email"
                  placeholder="admissions@school.ac.ke"
                  value={mailboxAddress}
                  onChange={(e) => setMailboxAddress(e.target.value)}
                />
              </div>

              {conn?.provider === "google_workspace" && (
                <div className="p-3 rounded-[8px] bg-[#F3ECFD] border border-[#E8E8ED] flex flex-wrap items-center justify-between gap-3">
                  <div className="text-[13px]">
                    {conn.hasGoogleRefreshToken ? (
                      <span className="text-[#17613F] font-medium">
                        <CheckCircle2 className="w-4 h-4 inline mr-1 -mt-0.5" />
                        Connected as <strong>{conn.googleConnectedEmail ?? conn.mailboxAddress}</strong>{" "}
                        (token saved)
                      </span>
                    ) : (
                      <span className="text-[#777777]">
                        Client credentials saved. Click Connect with Google to authorise Gmail access.
                      </span>
                    )}
                  </div>
                  <a
                    href="/api/settings/mailbox/google/start"
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-[8px] bg-[#2457C5] text-white text-[14px] font-medium no-underline hover:opacity-95"
                  >
                    <Plug className="w-4 h-4" />
                    {conn.hasGoogleRefreshToken ? "Reconnect with Google" : "Connect with Google"}
                  </a>
                </div>
              )}
            </>
          )}

          {/* MICROSOFT 365 */}
          {provider === "microsoft_365" && (
            <>
              <div className="p-3.5 rounded-[10px] bg-[#EDF2FC] border border-[#C7D7F5] text-[13px] text-[#1D1D1F] flex flex-col gap-2">
                <div>
                  <strong>Microsoft Graph (app-only, no password SMTP):</strong> Microsoft is
                  retiring basic password SMTP. PREMIUM EDUCATIONAL INSTITUTION CRM connects directly to Microsoft Graph using
                  client credentials and sends raw MIME so <code>In-Reply-To</code>,{" "}
                  <code>References</code>, and <code>List-Unsubscribe</code> headers are preserved.
                </div>
                <div>
                  In Microsoft Entra ID, register an app, add Microsoft Graph{" "}
                  <strong>Application</strong> permissions <code>Mail.Send</code> and{" "}
                  <code>Mail.Read</code>, and grant admin consent. Then restrict the app to only
                  this mailbox using Exchange <strong>RBAC for Applications</strong>:
                </div>
                <pre className="p-3 rounded bg-white border border-[#D2D2DA] text-[11.5px] leading-[18px] overflow-x-auto m-0">
{`Connect-ExchangeOnline
New-ManagementScope -Name "MEC-ONE-Admissions-Mailbox" \`
  -RecipientRestrictionFilter "PrimarySmtpAddress -eq '${sampleMailbox}'"
New-ManagementRoleAssignment -App "${sampleClientId}" \`
  -Role "Application Mail.Send" -CustomResourceScope "MEC-ONE-Admissions-Mailbox"
New-ManagementRoleAssignment -App "${sampleClientId}" \`
  -Role "Application Mail.Read" -CustomResourceScope "MEC-ONE-Admissions-Mailbox"
Test-ServicePrincipalAuthorization -Identity "${sampleClientId}" -Resource "${sampleMailbox}"`}
                </pre>
              </div>

              <div>
                <label htmlFor="mb-ms-email" className="block text-[13px] font-medium mb-1">
                  Microsoft 365 mailbox email address
                </label>
                <Input
                  id="mb-ms-email"
                  type="email"
                  required
                  placeholder="admissions@school.ac.ke"
                  value={mailboxAddress}
                  onChange={(e) => setMailboxAddress(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="mb-ms-tenant" className="block text-[13px] font-medium mb-1">
                    Directory (Tenant) ID
                  </label>
                  <Input
                    id="mb-ms-tenant"
                    required
                    placeholder="00000000-0000-0000-0000-000000000000"
                    value={msTenantId}
                    onChange={(e) => setMsTenantId(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="mb-ms-client" className="block text-[13px] font-medium mb-1">
                    Application (Client) ID
                  </label>
                  <Input
                    id="mb-ms-client"
                    required
                    placeholder="00000000-0000-0000-0000-000000000000"
                    value={msClientId}
                    onChange={(e) => setMsClientId(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="mb-ms-secret" className="block text-[13px] font-medium mb-1">
                  Client Secret{" "}
                  {conn?.hasMicrosoftClientSecret && (
                    <span className="ml-1 px-1.5 py-0.5 rounded bg-[#E6F4EC] text-[#17613F] text-[11px] font-semibold">
                      saved
                    </span>
                  )}
                </label>
                <Input
                  id="mb-ms-secret"
                  type="password"
                  autoComplete="new-password"
                  placeholder={
                    conn?.hasMicrosoftClientSecret
                      ? "Saved — leave blank to keep current client secret"
                      : "Enter Entra Client Secret value"
                  }
                  value={msClientSecret}
                  onChange={(e) => setMsClientSecret(e.target.value)}
                />
              </div>
            </>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save mailbox settings"}
            </Button>
            {isConnected && (
              <Button
                type="button"
                variant="secondary"
                disabled={testing}
                onClick={handleTestConnection}
              >
                <Plug className="w-4 h-4" />
                {testing ? "Testing..." : "Test connection"}
              </Button>
            )}
            {isConnected && !confirmDisconnect && (
              <Button
                type="button"
                variant="danger"
                onClick={() => setConfirmDisconnect(true)}
              >
                <Trash2 className="w-4 h-4" />
                Disconnect
              </Button>
            )}
          </div>

          {confirmDisconnect && (
            <div className="p-3.5 rounded-[10px] bg-[#FDECEA] border border-[#F3C4C0] flex flex-wrap items-center justify-between gap-3">
              <div className="text-[13px] text-[#C4251D]">
                <strong>Disconnect mailbox?</strong> This removes all stored passwords, client
                secrets, and OAuth tokens, and returns PREMIUM EDUCATIONAL INSTITUTION CRM to the test outbox and fake inbox.
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="danger"
                  disabled={disconnecting}
                  onClick={handleDisconnect}
                >
                  {disconnecting ? "Disconnecting..." : "Yes, disconnect & remove secrets"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setConfirmDisconnect(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {conn?.lastTestedAt && (
            <div className="text-[13px] text-[#777777]">
              Last connection test ({formatDateTimeNairobi(conn.lastTestedAt)}):{" "}
              {conn.lastTestOk ? (
                <span className="text-[#17613F] font-medium">Passed</span>
              ) : (
                <span className="text-[#C4251D] font-medium">
                  Failed — {conn.lastTestError ?? "Unknown error"}
                </span>
              )}
            </div>
          )}
        </form>
      </Card>

      {conn && !conn.envSafety.productionLocked && (
        <TesterEmailsCard<MailboxConnectionView>
          testers={conn.envSafety.testerEmails}
          serverAddresses={conn.envSafety.serverAllowlist}
          sendingAllowed={conn.envSafety.configuredDeliveryMode === "live"}
          onChanged={setConn}
        />
      )}

      {/* Separate Send test email card */}
      <Card>
        <h3 className="text-[16px] font-semibold m-0 mb-1">3. Send test email</h3>
        <p className="text-[13px] text-[#777777] mt-0 mb-3">
          Sends one real test email through the connected mailbox. It can only go to one of the tester
          emails, and live sending is locked in production.
        </p>

        <form
          onSubmit={handleSendTestEmail}
          className="flex flex-wrap items-end gap-3 max-w-[520px]"
        >
          <div className="flex-1 min-w-[240px]">
            <label htmlFor="mb-test-to" className="block text-[13px] font-medium mb-1">
              Tester email
            </label>
            <Input
              id="mb-test-to"
              type="email"
              required
              placeholder={allowlist[0] ?? "tester@example.com"}
              value={testEmailTo}
              onChange={(e) => setTestEmailTo(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant="secondary"
            disabled={sendingTest || !isConnected}
          >
            <Send className="w-4 h-4" />
            {sendingTest ? "Sending..." : "Send test email"}
          </Button>
        </form>
        {!isConnected && (
          <p className="text-[12px] text-[#777777] mt-2 mb-0">
            <Mail className="w-3.5 h-3.5 inline mr-1 -mt-0.5" />
            Save and connect a mailbox above before sending a test email.
          </p>
        )}
      </Card>
    </div>
  );
}
