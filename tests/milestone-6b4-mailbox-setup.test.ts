import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { desc, eq } from "drizzle-orm";
import { db } from "../src/db";
import { auditLogs, mailboxConnections, mailboxSyncState, users } from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import {
  isPrivateOrLocalIp,
  validateImapPort,
  validatePublicMailHost,
  validateSmtpPort,
} from "../src/server/adapters/mailbox-security";
import {
  buildGoogleOAuthUrl,
  GoogleGmailEmailProvider,
  GoogleGmailInboundProvider,
  type FetchLike,
} from "../src/server/adapters/google-gmail-adapter";
import {
  MicrosoftGraphEmailProvider,
  MicrosoftGraphInboundProvider,
} from "../src/server/adapters/microsoft-graph-adapter";
import {
  completeGoogleWorkspaceOAuth,
  disconnectMailboxConnection,
  getMailboxConnectionForAdmin,
  getPrimaryMailboxRow,
  MailboxConfigError,
  resolveEmailProviderForRecipientAsync,
  resolveInboundMailboxProviderAsync,
  saveMailboxConnection,
  sendMailboxTestEmail,
  startGoogleWorkspaceOAuth,
  testMailboxConnection,
} from "../src/server/services/mailbox-connection-service";

async function getActorByEmail(email: string): Promise<SessionUser> {
  const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  assert.ok(u, `Test user ${email} must exist`);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    sectionSlugs: u.sectionSlugs ?? [],
    totpEnabled: u.totpEnabled,
    sessionId: "test-session",
    twoFactorVerified: true,
  };
}

async function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>
): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(overrides)) {
    saved[k] = process.env[k];
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  try {
    await fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
const privateDns = async () => [{ address: "10.20.30.40", family: 4 }];

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${h}.${p}.fakesig`;
}

test("6b-4 add-on: SSRF host & TLS port validation refuses local/private hosts and non-TLS ports", async () => {
  assert.equal(isPrivateOrLocalIp("127.0.0.1"), true);
  assert.equal(isPrivateOrLocalIp("10.0.0.1"), true);
  assert.equal(isPrivateOrLocalIp("172.16.5.1"), true);
  assert.equal(isPrivateOrLocalIp("192.168.1.50"), true);
  assert.equal(isPrivateOrLocalIp("169.254.169.254"), true);
  assert.equal(isPrivateOrLocalIp("::1"), true);
  assert.equal(isPrivateOrLocalIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrLocalIp("93.184.216.34"), false);

  for (const badHost of [
    "localhost",
    "mail.localhost",
    "printer.local",
    "db.internal",
    "127.0.0.1",
    "10.0.0.5",
    "192.168.0.1",
    "169.254.169.254",
    "::1",
    "http://smtp.hostinger.com",
  ]) {
    await assert.rejects(
      () => validatePublicMailHost(badHost, "SMTP server", { dnsLookup: publicDns }),
      /local|private|hostname/i,
      `Expected ${badHost} to be rejected`
    );
  }

  // Public-looking hostname resolving to private RFC 1918 IP must be rejected
  await assert.rejects(
    () => validatePublicMailHost("sneaky.example.com", "IMAP server", { dnsLookup: privateDns }),
    /private or local/i
  );

  // Valid public host passes
  assert.equal(
    await validatePublicMailHost("smtp.hostinger.com", "SMTP server", { dnsLookup: publicDns }),
    "smtp.hostinger.com"
  );

  // Port checks: IMAP 993 only, SMTP 465 or 587 only
  assert.equal(validateImapPort(993), 993);
  assert.throws(() => validateImapPort(143), /993/);
  assert.equal(validateSmtpPort(465), 465);
  assert.equal(validateSmtpPort(587), 587);
  assert.throws(() => validateSmtpPort(25), /465 or 587/);
  assert.throws(() => validateSmtpPort(2525), /465 or 587/);
});

test("6b-4 add-on: Super Admin only RBAC enforced on mailbox setup, test, send, and disconnect", async () => {
  const nonAdmins = [
    await getActorByEmail("mercy.wambui@mec-test.local"), // head_of_admissions
    await getActorByEmail("faith.achieng@mec-test.local"), // admissions_officer
    await getActorByEmail("reception@mec-test.local"), // front_office
    await getActorByEmail("marketing@mec-test.local"), // marketing
    await getActorByEmail("leadership@mec-test.local"), // leadership
  ];

  for (const actor of nonAdmins) {
    await assert.rejects(
      () => getMailboxConnectionForAdmin(actor),
      (err: unknown) => err instanceof MailboxConfigError && err.status === 403
    );
    await assert.rejects(
      () => saveMailboxConnection({ provider: "hostinger", mailboxAddress: "a@b.com", password: "x" }, actor),
      (err: unknown) => err instanceof MailboxConfigError && err.status === 403
    );
    await assert.rejects(
      () => testMailboxConnection(actor),
      (err: unknown) => err instanceof MailboxConfigError && err.status === 403
    );
    await assert.rejects(
      () => sendMailboxTestEmail("a@b.com", actor),
      (err: unknown) => err instanceof MailboxConfigError && err.status === 403
    );
    await assert.rejects(
      () => disconnectMailboxConnection(actor),
      (err: unknown) => err instanceof MailboxConfigError && err.status === 403
    );
  }
});

test("6b-4 add-on: Hostinger/IMAP-SMTP encrypted storage, cursor reset, test connection, allowlisted test email, and disconnect", async () => {
  const admin = await getActorByEmail("admin@mec-test.local");
  const secretPass = "SuperSecretMailboxPass-991!";

  try {
    // Start clean
    await disconnectMailboxConnection(admin);

    // With nothing set up, stays on test outbox and fake inbox
    await withEnv({ APP_ENV: "local", EMAIL_DELIVERY_MODE: "outbox", INBOUND_MAILBOX_PROVIDER: "fake" }, async () => {
      const out = await resolveEmailProviderForRecipientAsync("parent@example.org");
      assert.equal(out.deliveryMode, "outbox");
      assert.equal(out.provider.name, "outbox");
      const inb = await resolveInboundMailboxProviderAsync();
      assert.equal(inb.provider.name, "fake");
    });

    // Seed an existing IMAP cursor to verify changing provider/address resets it
    await db
      .insert(mailboxSyncState)
      .values({ provider: "imap", cursor: JSON.stringify({ uidValidity: 123, lastUid: 55 }) })
      .onConflictDoUpdate({
        target: mailboxSyncState.provider,
        set: { cursor: JSON.stringify({ uidValidity: 123, lastUid: 55 }) },
      });

    // Save Hostinger mailbox
    const savedView = await saveMailboxConnection(
      {
        provider: "hostinger",
        mailboxAddress: "admissions@example.org",
        password: secretPass,
      },
      admin,
      { dnsLookup: publicDns }
    );
    assert.equal(savedView.provider, "hostinger");
    assert.equal(savedView.imapHost, "imap.hostinger.com");
    assert.equal(savedView.imapPort, 993);
    assert.equal(savedView.smtpHost, "smtp.hostinger.com");
    assert.equal(savedView.smtpPort, 465);
    assert.equal(savedView.hasPassword, true);
    assert.equal(JSON.stringify(savedView).includes(secretPass), false, "Password must never be returned to browser");

    // Verify encrypted at rest in DB
    const rawRow = await getPrimaryMailboxRow();
    assert.ok(rawRow?.passwordEncrypted);
    assert.equal(rawRow.passwordEncrypted.includes(secretPass), false, "Password must be encrypted at rest");
    assert.equal(rawRow.updatedById, admin.id);

    // Verify cursor was reset when provider changed
    const [syncAfterSave] = await db
      .select()
      .from(mailboxSyncState)
      .where(eq(mailboxSyncState.provider, "imap"))
      .limit(1);
    assert.equal(syncAfterSave?.cursor, null, "Cursor must reset on provider/address change");

    // The saved password is never reused for another server or mailbox
    for (const change of [
      { smtpHost: "smtp.attacker.example" },
      { imapHost: "imap.attacker.example" },
      { mailboxAddress: "other@example.org" },
    ]) {
      await assert.rejects(
        () =>
          saveMailboxConnection(
            { provider: "imap_smtp", mailboxAddress: "admissions@example.org", imapHost: "imap.hostinger.com", smtpHost: "smtp.hostinger.com", ...change },
            admin,
            { dnsLookup: publicDns }
          ),
        /type the mailbox password again/
      );
    }
    assert.equal((await getPrimaryMailboxRow())?.smtpHost, "smtp.hostinger.com");

    // Verify audit log recorded who changed it with zero secrets
    const [lastAudit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "mailbox_connection_updated"))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    assert.ok(lastAudit);
    assert.equal(lastAudit.userId, admin.id);
    assert.equal(JSON.stringify(lastAudit.afterJson).includes(secretPass), false);

    // Test connection checks BOTH SMTP and IMAP without sending any email
    let smtpSentCount = 0;
    let smtpVerified = false;
    let imapConnected = false;
    const testOk = await testMailboxConnection(admin, {
      dnsLookup: publicDns,
      smtpTransport: {
        async verify() {
          smtpVerified = true;
        },
        async sendMail() {
          smtpSentCount++;
          return { messageId: "<should-not-run>" };
        },
      },
      imapClientFactory: () => ({
        mailbox: { uidValidity: 1, uidNext: 1 },
        async connect() {
          imapConnected = true;
        },
        async getMailboxLock(_path, opts) {
          assert.equal(opts?.readOnly, true);
          return { release() {} };
        },
        async *fetch() {},
        async logout() {},
      }),
    });
    assert.equal(testOk.ok, true);
    assert.equal(smtpVerified, true);
    assert.equal(imapConnected, true);
    assert.equal(smtpSentCount, 0, "Test connection must send nothing");

    // Test connection failure scrubs password from error
    const testFail = await testMailboxConnection(admin, {
      dnsLookup: publicDns,
      smtpTransport: {
        async verify() {
          throw new Error(`535 Auth failed for ${secretPass}`);
        },
        async sendMail() {
          return {};
        },
      },
      imapClientFactory: () => ({
        mailbox: false,
        async connect() {},
        async getMailboxLock() {
          return { release() {} };
        },
        async *fetch() {},
        async logout() {},
      }),
    });
    assert.equal(testFail.ok, false);
    assert.ok(testFail.error);
    assert.equal(testFail.error.includes(secretPass), false, "Password must be scrubbed from errors");

    // Send test email: refused for non-allowlisted address, refused in production, succeeds for allowlisted address
    await withEnv(
      {
        APP_ENV: "staging",
        EMAIL_DELIVERY_MODE: "live",
        EMAIL_ALLOWLIST: "tester@example.org",
      },
      async () => {
        await assert.rejects(
          () => sendMailboxTestEmail("stranger@example.org", admin, { dnsLookup: publicDns }),
          /only go to a tester/i
        );

        let sentTo = "";
        const sendRes = await sendMailboxTestEmail("tester@example.org", admin, {
          dnsLookup: publicDns,
          smtpTransport: {
            async sendMail(opts) {
              sentTo = String(opts.to ?? "");
              return { messageId: "<test-sent-1@example.org>" };
            },
          },
        });
        assert.equal(sendRes.ok, true);
        assert.equal(sentTo, "tester@example.org");
      }
    );

    // Production remains locked for sendMailboxTestEmail
    await withEnv(
      {
        APP_ENV: "production",
        EMAIL_DELIVERY_MODE: "live",
        EMAIL_ALLOWLIST: "tester@example.org",
      },
      async () => {
        await assert.rejects(
          () => sendMailboxTestEmail("tester@example.org", admin, { dnsLookup: publicDns }),
          /locked in production/i
        );
      }
    );

    // Disconnect wipes all stored secrets
    const discView = await disconnectMailboxConnection(admin);
    assert.equal(discView.provider, "none");
    assert.equal(discView.hasPassword, false);
    const afterDisc = await getPrimaryMailboxRow();
    assert.equal(afterDisc?.passwordEncrypted, null);
  } finally {
    await disconnectMailboxConnection(admin);
  }
});

test("6b-4 add-on: Google Workspace OAuth, Gmail API MIME send, read-only history receive, and test connection (fake HTTP)", async () => {
  const admin = await getActorByEmail("admin@mec-test.local");
  const fakeClientSecret = "GOCSPX-FakeSecret-7788";
  const fakeRefreshToken = "1//fake-refresh-token-9900";
  const fakeAccessToken = "ya29.fake-access-token-1122";

  try {
    await disconnectMailboxConnection(admin);

    // 1. Save Google Client ID & Secret
    const saved = await saveMailboxConnection(
      {
        provider: "google_workspace",
        googleClientId: "123456.apps.googleusercontent.com",
        googleClientSecret: fakeClientSecret,
        mailboxAddress: "admissions@school.ac.ke",
      },
      admin
    );
    assert.equal(saved.provider, "google_workspace");
    assert.equal(saved.hasGoogleClientSecret, true);
    assert.equal(saved.hasGoogleRefreshToken, false);
    assert.equal(JSON.stringify(saved).includes(fakeClientSecret), false);

    // 2. Start OAuth URL includes gmail.send + gmail.readonly + offline + consent
    const authUrl = await startGoogleWorkspaceOAuth({
      actor: admin,
      redirectUri: "https://mecone.example.com/api/settings/mailbox/google/callback",
      state: "state-abc",
    });
    const parsedUrl = new URL(authUrl);
    assert.equal(parsedUrl.searchParams.get("access_type"), "offline");
    assert.equal(parsedUrl.searchParams.get("prompt"), "consent");
    assert.ok(parsedUrl.searchParams.get("scope")?.includes("gmail.send"));
    assert.ok(parsedUrl.searchParams.get("scope")?.includes("gmail.readonly"));
    assert.equal(
      buildGoogleOAuthUrl({
        clientId: "cid",
        redirectUri: "https://x/cb",
        state: "s",
      }).includes("accounts.google.com"),
      true
    );

    // 3. Complete OAuth callback with fake Google endpoints
    const fakeOAuthFetch: FetchLike = async (url) => {
      const u = String(url);
      if (u.includes("tokeninfo")) {
        return makeJsonResponse({
          scope: "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly",
        });
      }
      if (u.includes("oauth2.googleapis.com/token")) {
        return makeJsonResponse({
          access_token: fakeAccessToken,
          refresh_token: fakeRefreshToken,
          expires_in: 3600,
        });
      }
      if (u.includes("/users/me/profile")) {
        return makeJsonResponse({ emailAddress: "admissions@school.ac.ke", historyId: "5001" });
      }
      return makeJsonResponse({ error: "unexpected" }, 404);
    };

    const connected = await completeGoogleWorkspaceOAuth({
      actor: admin,
      code: "auth-code-xyz",
      redirectUri: "https://mecone.example.com/api/settings/mailbox/google/callback",
      fetchImpl: fakeOAuthFetch,
    });
    assert.equal(connected.hasGoogleRefreshToken, true);
    assert.equal(connected.googleConnectedEmail, "admissions@school.ac.ke");
    assert.equal(JSON.stringify(connected).includes(fakeRefreshToken), false);

    // 4. Test connection passes when both scopes are present and sends nothing
    const testRes = await testMailboxConnection(admin, { fetchImpl: fakeOAuthFetch });
    assert.equal(testRes.ok, true);

    // 5. Gmail API send encodes RFC 2822 MIME with UTF-8, attachment, In-Reply-To, List-Unsubscribe, X-MEC-ONE-Outbound
    let capturedRaw = "";
    const gmailSender = new GoogleGmailEmailProvider({
      clientId: "123456.apps.googleusercontent.com",
      clientSecret: fakeClientSecret,
      refreshToken: fakeRefreshToken,
      accessToken: fakeAccessToken,
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      mailboxAddress: "admissions@school.ac.ke",
      fetchImpl: async (url, init) => {
        assert.ok(String(url).includes("/users/me/messages/send"));
        const body = JSON.parse(String(init?.body ?? "{}")) as { raw: string };
        capturedRaw = Buffer.from(body.raw, "base64url").toString("utf8");
        return makeJsonResponse({ id: "gmail-msg-1" });
      },
    });
    await gmailSender.sendEmail({
      to: "parent@example.org",
      subject: "Habari ya asubuhi — Jambo!",
      bodyText: "Karibu Moi Educational Centre.",
      inReplyTo: "<parent-msg@example.org>",
      references: "<parent-msg@example.org>",
      stopUrl: "https://mecone.example.com/stop/tok123",
      attachment: {
        filename: "offer.pdf",
        contentType: "application/pdf",
        buffer: Buffer.from("%PDF-1.4\nhello"),
      },
    });
    assert.match(capturedRaw, /^x-mec-one-outbound:\s*1\r?$/im);
    assert.ok(capturedRaw.includes("List-Unsubscribe: <https://mecone.example.com/stop/tok123>"));
    assert.ok(capturedRaw.includes("In-Reply-To: <parent-msg@example.org>"));
    assert.ok(capturedRaw.includes("offer.pdf"));

    // 6. Gmail API inbound: first connection starts from NOW (0 old messages), second fetches only newly added
    const rawIncoming = Buffer.from(
      [
        "From: Parent One <parent@example.org>",
        "To: admissions@school.ac.ke",
        "Subject: Enquiry for PP1",
        "Message-ID: <g-in-1@example.org>",
        'Content-Type: text/plain; charset="utf-8"',
        "",
        "Hello, we would like to apply.",
      ].join("\r\n")
    ).toString("base64url");

    const gmailInbound = new GoogleGmailInboundProvider({
      clientId: "123456.apps.googleusercontent.com",
      clientSecret: fakeClientSecret,
      refreshToken: fakeRefreshToken,
      accessToken: fakeAccessToken,
      tokenExpiresAt: new Date(Date.now() + 3600_000),
      mailboxAddress: "admissions@school.ac.ke",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("/users/me/profile")) {
          return makeJsonResponse({ emailAddress: "admissions@school.ac.ke", historyId: "5001" });
        }
        if (u.includes("/users/me/history")) {
          return makeJsonResponse({
            historyId: "5005",
            history: [{ messagesAdded: [{ message: { id: "gmsg-42", labelIds: ["INBOX"] } }] }],
          });
        }
        if (u.includes("/users/me/messages/gmsg-42")) {
          return makeJsonResponse({
            id: "gmsg-42",
            raw: rawIncoming,
            internalDate: String(Date.now()),
          });
        }
        return makeJsonResponse({}, 404);
      },
    });

    const first = await gmailInbound.fetchNewMessages(null, 20);
    assert.equal(first.items.length, 0, "First connection must start from now and import 0 old emails");
    assert.ok(first.nextCursor?.includes("5001"));

    const second = await gmailInbound.fetchNewMessages(first.nextCursor, 20);
    assert.equal(second.items.length, 1);
    assert.equal(second.items[0].providerMessageId, "gmail:gmsg-42");
    assert.equal(second.items[0].fromEmail, "parent@example.org");
    assert.ok(second.nextCursor?.includes("5005"));

    // Disconnect wipes Google secrets and tokens
    await disconnectMailboxConnection(admin);
    const after = await getPrimaryMailboxRow();
    assert.equal(after?.googleClientSecretEncrypted, null);
    assert.equal(after?.googleRefreshTokenEncrypted, null);
    assert.equal(after?.googleAccessTokenEncrypted, null);
  } finally {
    await disconnectMailboxConnection(admin);
  }
});

test("6b-4 add-on: Microsoft 365 Graph app-only MIME send, read-only receive, and RBAC test connection (fake HTTP)", async () => {
  const admin = await getActorByEmail("admin@mec-test.local");
  const fakeMsSecret = "ms-secret-value-554433";
  const goodToken = makeFakeJwt({ roles: ["Mail.Send", "Mail.Read"] });
  const missingRoleToken = makeFakeJwt({ roles: ["Mail.Read"] });

  try {
    await disconnectMailboxConnection(admin);

    const saved = await saveMailboxConnection(
      {
        provider: "microsoft_365",
        mailboxAddress: "admissions@school.ac.ke",
        microsoftTenantId: "11111111-2222-3333-4444-555555555555",
        microsoftClientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        microsoftClientSecret: fakeMsSecret,
      },
      admin
    );
    assert.equal(saved.provider, "microsoft_365");
    assert.equal(saved.hasMicrosoftClientSecret, true);
    assert.equal(JSON.stringify(saved).includes(fakeMsSecret), false);

    // Test connection succeeds with Mail.Send + Mail.Read + Inbox 200
    const okRes = await testMailboxConnection(admin, {
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("login.microsoftonline.com")) {
          return makeJsonResponse({ access_token: goodToken, expires_in: 3600 });
        }
        if (u.includes("/mailFolders/Inbox")) {
          return makeJsonResponse({ id: "inbox-id", displayName: "Inbox" });
        }
        return makeJsonResponse({}, 404);
      },
    });
    assert.equal(okRes.ok, true);

    // Test connection fails clearly when Mail.Send is missing
    const badRoleRes = await testMailboxConnection(admin, {
      fetchImpl: async () => makeJsonResponse({ access_token: missingRoleToken, expires_in: 3600 }),
    });
    assert.equal(badRoleRes.ok, false);
    assert.ok(badRoleRes.error?.includes("Mail.Send"));

    // Microsoft Graph MIME send uses Content-Type: text/plain + Base64 RFC 2822 preserving headers
    let capturedContentType = "";
    let capturedMime = "";
    const msSender = new MicrosoftGraphEmailProvider({
      tenantId: "11111111-2222-3333-4444-555555555555",
      clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      clientSecret: fakeMsSecret,
      mailboxAddress: "admissions@school.ac.ke",
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.includes("login.microsoftonline.com")) {
          return makeJsonResponse({ access_token: goodToken, expires_in: 3600 });
        }
        assert.ok(u.includes("/users/admissions%40school.ac.ke/sendMail"));
        const hdrs = init?.headers as Record<string, string>;
        capturedContentType = hdrs["Content-Type"] ?? "";
        capturedMime = Buffer.from(String(init?.body ?? ""), "base64").toString("utf8");
        return new Response(null, { status: 202 });
      },
    });

    await msSender.sendEmail({
      to: "parent@example.org",
      subject: "M365 MIME test",
      bodyText: "Testing MIME headers on Microsoft Graph.",
      inReplyTo: "<orig@example.org>",
      references: "<orig@example.org>",
      stopUrl: "https://mecone.example.com/stop/ms999",
    });
    assert.equal(capturedContentType, "text/plain");
    assert.ok(capturedMime.includes("In-Reply-To: <orig@example.org>"));
    assert.ok(capturedMime.includes("List-Unsubscribe: <https://mecone.example.com/stop/ms999>"));
    assert.match(capturedMime, /^x-mec-one-outbound:\s*1\r?$/im);

    // Microsoft Graph inbound: starts from NOW on first connect, fetches /$value MIME on next poll
    const rawEml = [
      "From: Parent M365 <parent-m365@example.org>",
      "To: admissions@school.ac.ke",
      "Subject: Grade 4 inquiry",
      "Message-ID: <m365-in-1@example.org>",
      'Content-Type: text/plain; charset="utf-8"',
      "",
      "Hello from Microsoft 365.",
    ].join("\r\n");

    const msInbound = new MicrosoftGraphInboundProvider({
      tenantId: "11111111-2222-3333-4444-555555555555",
      clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      clientSecret: fakeMsSecret,
      mailboxAddress: "admissions@school.ac.ke",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("login.microsoftonline.com")) {
          return makeJsonResponse({ access_token: goodToken, expires_in: 3600 });
        }
        if (u.includes("/mailFolders/Inbox/messages")) {
          return makeJsonResponse({
            value: [{ id: "AAMk-msg-1", receivedDateTime: new Date(Date.now() + 5000).toISOString() }],
          });
        }
        if (u.includes("/messages/AAMk-msg-1/$value")) {
          return new Response(rawEml, { status: 200, headers: { "Content-Type": "text/plain" } });
        }
        return makeJsonResponse({}, 404);
      },
    });

    const first = await msInbound.fetchNewMessages(null, 20);
    assert.equal(first.items.length, 0, "First connection must start from now and import 0 old emails");
    assert.ok(first.nextCursor);

    const second = await msInbound.fetchNewMessages(first.nextCursor, 20);
    assert.equal(second.items.length, 1);
    assert.equal(second.items[0].providerMessageId, "m365:AAMk-msg-1");
    assert.equal(second.items[0].fromEmail, "parent-m365@example.org");

    // Disconnect wipes Microsoft secret
    await disconnectMailboxConnection(admin);
    const after = await getPrimaryMailboxRow();
    assert.equal(after?.microsoftClientSecretEncrypted, null);
  } finally {
    await disconnectMailboxConnection(admin);
  }
});
