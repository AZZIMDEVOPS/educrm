import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import nodemailer, { type SendMailOptions } from "nodemailer";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../src/db";
import {
  applications,
  children,
  emailAddressBlocks,
  families,
  grades,
  guardians,
  inboundEmails,
  intakes,
  mailboxSyncState,
  outboundMessages,
  sections,
  sequenceEnrolments,
  sequences,
  users,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import {
  classifySmtpError,
  createSmtpEmailProvider,
  EmailSendError,
  getEmailDeliveryStatus,
  getEmailProviderForRecipient,
} from "../src/server/adapters/email-adapter";
import {
  createImapInboundMailboxProvider,
  setTestInboundMailboxProvider,
  type ImapClientLike,
  type ImapFetchedRaw,
} from "../src/server/adapters/inbound-mailbox-adapter";
import { createEnquiry } from "../src/server/services/enquiry-service";
import {
  processInboundMailbox,
  simulateFakeInboundEmail,
} from "../src/server/services/inbound-email-service";
import { releaseOutboundMessage } from "../src/server/services/message-service";
import {
  processDueSequenceDrafts,
  rebuildWaitingSequenceDraftsForApplication,
  startSequenceForApplication,
  stopSequenceEnrolmentById,
  updateSequence,
} from "../src/server/services/sequence-service";
import { updateChildApplicationDetails } from "../src/server/services/stage-service";

async function getAdmin(): Promise<SessionUser> {
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      totpEnabled: users.totpEnabled,
    })
    .from(users)
    .where(and(eq(users.role, "super_admin"), eq(users.status, "active")))
    .limit(1);
  if (!row) throw new Error("No active super_admin");
  return { ...row, sectionSlugs: [], sessionId: "test-session", twoFactorVerified: true };
}

function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void> | void
) {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(overrides)) {
    saved[k] = process.env[k];
    if (overrides[k] === undefined) delete process.env[k];
    else process.env[k] = overrides[k];
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of Object.keys(overrides)) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });
}

test("6b-4 Live sending policy: unlocked on local/staging for allowlist only; production stays locked", async () => {
  await withEnv(
    {
      APP_ENV: "staging",
      EMAIL_PROVIDER: "smtp",
      EMAIL_DELIVERY_MODE: "live",
      EMAIL_ALLOWLIST: "allowed.parent@example.org",
      EMAIL_FROM_ADDRESS: "admissions@example.com",
      EMAIL_FROM_NAME: "Moi Educational Centre",
      MAILBOX_USER: "admissions@example.com",
      MAILBOX_PASSWORD: "fake-secret-password",
    },
    () => {
      const status = getEmailDeliveryStatus();
      assert.equal(status.effectiveMode, "live");
      assert.equal(status.liveLockedUntil6b, false);

      const allowed = getEmailProviderForRecipient("allowed.parent@example.org");
      assert.equal(allowed.deliveryMode, "live");
      assert.equal(allowed.provider.name, "smtp");

      const other = getEmailProviderForRecipient("someone.else@example.org");
      assert.equal(other.deliveryMode, "outbox");
      assert.equal(other.provider.name, "outbox");
    }
  );

  // Production stays locked even with EMAIL_DELIVERY_MODE=live and wildcard
  await withEnv(
    {
      APP_ENV: "production",
      EMAIL_PROVIDER: "smtp",
      EMAIL_DELIVERY_MODE: "live",
      EMAIL_ALLOWLIST: "*",
      EMAIL_FROM_ADDRESS: "admissions@example.com",
      EMAIL_FROM_NAME: "Moi Educational Centre",
      MAILBOX_USER: "admissions@example.com",
      MAILBOX_PASSWORD: "fake-secret-password",
    },
    () => {
      const status = getEmailDeliveryStatus();
      assert.equal(status.effectiveMode, "outbox");
      assert.equal(status.liveLockedUntil6b, true);
      const res = getEmailProviderForRecipient("anyone@example.org");
      assert.equal(res.deliveryMode, "outbox");
      assert.equal(res.provider.name, "outbox");
    }
  );
});

test("6b-4 SMTP driver: proper MIME with UTF-8, attachment, headers, timeout=uncertain, password never leaked", async () => {
  const secretPw = "super-secret-mailbox-pw-999";
  await withEnv(
    {
      EMAIL_FROM_ADDRESS: "admissions@example.com",
      EMAIL_FROM_NAME: "Moi Educational Centre",
      MAILBOX_USER: "admissions@example.com",
      MAILBOX_PASSWORD: secretPw,
    },
    async () => {
      // 1. Use nodemailer streamTransport to serialize real MIME without network
      let capturedRaw = "";
      const streamTransport = nodemailer.createTransport({
        streamTransport: true,
        newline: "unix",
        buffer: true,
      });
      const fakeTransport = {
        async sendMail(opts: SendMailOptions) {
          const info = await streamTransport.sendMail(opts);
          capturedRaw = (info.message as Buffer).toString("utf8");
          return { messageId: info.messageId };
        },
      };

      const smtp = createSmtpEmailProvider(fakeTransport);
      const res = await smtp.sendEmail({
        to: "allowed.parent@example.org",
        subject: "Habari — Maombi ya Zuri (Chekechea) ✓",
        bodyText: "Mpendwa MZAZI,\nAsante kwa kuwasiliana na shule yetu — Karibu!",
        bodyHtml: "<p>Mpendwa MZAZI, Karibu!</p>",
        rfcMessageId: "<mec-one-test-123@example.com>",
        inReplyTo: "<parent-msg-1@example.org>",
        references: "<parent-msg-1@example.org>",
        stopUrl: "https://mecone.example.com/stop/testtoken123",
        attachment: {
          filename: "MEC-Offer-Letter.pdf",
          contentType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4\n%fake-pdf\n", "utf8"),
        },
      });

      assert.equal(res.deliveryMode, "live");
      assert.equal(res.provider, "smtp");
      assert.equal(res.externalMessageId, "<mec-one-test-123@example.com>");
      assert.match(capturedRaw, /Message-ID:\s*<mec-one-test-123@example\.com>/i);
      assert.match(capturedRaw, /In-Reply-To:\s*<parent-msg-1@example\.org>/i);
      assert.match(capturedRaw, /References:\s*<parent-msg-1@example\.org>/i);
      assert.match(
        capturedRaw,
        /List-Unsubscribe:\s*<https:\/\/mecone\.example\.com\/stop\/testtoken123>/i
      );
      assert.match(capturedRaw, /X-MEC-ONE-Outbound:\s*1/i);
      assert.match(capturedRaw, /MEC-Offer-Letter\.pdf/);
      assert.match(capturedRaw, /multipart\/mixed/i);

      // 2. Timeout after DATA -> uncertain_delivery (NEVER auto-retried), and password redacted
      const timeoutTransport = {
        async sendMail() {
          const e = new Error(`Socket timeout after DATA using ${secretPw}`) as Error & {
            code?: string;
            command?: string;
          };
          e.code = "ETIMEDOUT";
          e.command = "DATA";
          throw e;
        },
      };
      const smtpTimeout = createSmtpEmailProvider(timeoutTransport);
      await assert.rejects(
        () =>
          smtpTimeout.sendEmail({
            to: "allowed.parent@example.org",
            subject: "Test",
            bodyText: "Hello",
          }),
        (err: unknown) => {
          assert.ok(err instanceof EmailSendError);
          assert.equal(err.kind, "uncertain_delivery");
          assert.ok(!err.message.includes(secretPw), "Password must NEVER appear in errors");
          return true;
        }
      );

      // 3. Pre-accept refusal -> rejected_before_accept
      assert.equal(
        classifySmtpError(Object.assign(new Error("Auth failed"), { code: "EAUTH" })),
        "rejected_before_accept"
      );
      assert.equal(
        classifySmtpError(Object.assign(new Error("Mailbox rejected"), { responseCode: 550 })),
        "rejected_before_accept"
      );
      assert.equal(
        classifySmtpError(
          Object.assign(new Error("Connection reset"), { code: "ECONNRESET", command: "DATA" })
        ),
        "uncertain_delivery"
      );
    }
  );
});

test("6b-4 IMAP driver: read-only lock, start-from-now on first connect, incremental UIDs, UIDVALIDITY reset", async () => {
  let lockReadOnlySeen: boolean | undefined;
  let mockUidValidity = 1001;
  let mockUidNext = 50;
  let mockMessages: ImapFetchedRaw[] = [];

  const makeFakeClient = (): ImapClientLike => ({
    mailbox: { uidValidity: mockUidValidity, uidNext: mockUidNext },
    async connect() {},
    async getMailboxLock(_path, opts) {
      lockReadOnlySeen = opts?.readOnly;
      return { release() {} };
    },
    async *fetch() {
      for (const m of mockMessages) {
        yield m;
      }
    },
    async logout() {},
  });

  const imap = createImapInboundMailboxProvider(makeFakeClient);

  // 1. First connection (null cursor) -> starts from now (uidNext - 1 = 49), imports 0 old messages
  const first = await imap.fetchNewMessages(null, 50);
  assert.equal(lockReadOnlySeen, true, "IMAP MUST open INBOX in read-only mode");
  assert.equal(first.items.length, 0);
  assert.deepEqual(JSON.parse(first.nextCursor ?? "{}"), { uidValidity: 1001, lastUid: 49 });

  // 2. New message arrives with UID 50 (UTF-8 + attachment)
  const rawMime = [
    "From: =?UTF-8?B?V2FuamlrdSBNd2FuZ2k=?= <allowed.parent@example.org>",
    "To: admissions@example.com",
    "Subject: =?UTF-8?B?U3dhbGkga3VodXN1IFBQMSAtIEthcmlidQ==?=",
    "Message-ID: <imap-uid-50@example.org>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    'Content-Type: text/plain; charset="utf-8"',
    "",
    "Habari, tungependa kuuliza kuhusu PP1.",
    "--b1",
    'Content-Type: image/png; name="doc.png"',
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="doc.png"',
    "",
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "--b1--",
  ].join("\r\n");

  const receivedAt = new Date("2026-12-28T10:15:00.000Z");
  mockUidNext = 51;
  mockMessages = [{ uid: 50, source: Buffer.from(rawMime, "utf8"), internalDate: receivedAt }];

  const second = await imap.fetchNewMessages(first.nextCursor, 50);
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].providerMessageId, "imap:1001:50");
  assert.equal(second.items[0].fromEmail, "allowed.parent@example.org");
  assert.match(second.items[0].bodyText, /Habari, tungependa kuuliza/);
  assert.equal(second.items[0].receivedAt.toISOString(), receivedAt.toISOString());
  assert.equal(second.items[0].attachments?.length, 1);
  assert.equal(second.items[0].attachments?.[0].filename, "doc.png");
  assert.deepEqual(JSON.parse(second.nextCursor ?? "{}"), { uidValidity: 1001, lastUid: 50 });

  // 3. UIDVALIDITY changes (1001 -> 2002) -> resets cleanly to now without importing old mail
  mockUidValidity = 2002;
  mockUidNext = 12;
  mockMessages = [];
  const third = await imap.fetchNewMessages(second.nextCursor, 50);
  assert.equal(third.items.length, 0);
  assert.deepEqual(JSON.parse(third.nextCursor ?? "{}"), { uidValidity: 2002, lastUid: 11 });
});

test("6b-4 IMAP inbound filtering: non-prod allowlist, bounce pass-through, own-outbound & staff ignored", async () => {
  const admin = await getAdmin();
  const tag = Date.now().toString(36);
  const allowedSender = `imap.allow.${tag}@example.org`;
  const blockedSender = `imap.stranger.${tag}@example.org`;
  const bouncedRecip = `imap.bounced.${tag}@example.org`;

  // Create a family + sent outbound message so the bounce notice matches our own outbound mail
  const [grade] = await db
    .select({ id: grades.id })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(eq(grades.isActive, true))
    .orderBy(asc(sections.sortOrder), asc(grades.sortOrder))
    .limit(1);
  const [intake] = await db
    .select({ id: intakes.id })
    .from(intakes)
    .where(eq(intakes.isActive, true))
    .limit(1);

  const enq = await createEnquiry(
    {
      channel: "website",
      phone: `+254791${String(Math.floor(100000 + Math.random() * 899999))}`,
      guardianName: `Parent Bounce ${tag}`,
      guardianEmail: bouncedRecip,
      childName: `Child Bounce ${tag}`,
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  const [guard] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, enq.familyId))
    .limit(1);
  const sentMsgId = `<mec-one-bounce-ref-${tag}@example.com>`;
  await db.insert(outboundMessages).values({
    familyId: enq.familyId,
    applicationId: enq.applicationId,
    guardianId: guard.id,
    ownerId: admin.id,
    toEmail: bouncedRecip,
    channel: "email",
    language: "en",
    category: "service",
    messageKind: "manual",
    subject: "Welcome",
    body: "Hello",
    status: "sent",
    sentAt: new Date(),
    externalMessageId: sentMsgId,
  });

  // Pre-seed cursor with a unique uidValidity so repeated runs never collide on externalId
  const testUidValidity = Math.floor(Date.now() % 1_000_000_000);
  await db
    .insert(mailboxSyncState)
    .values({
      provider: "imap",
      cursor: JSON.stringify({ uidValidity: testUidValidity, lastUid: 100 }),
    })
    .onConflictDoUpdate({
      target: mailboxSyncState.provider,
      set: { cursor: JSON.stringify({ uidValidity: testUidValidity, lastUid: 100 }) },
    });

  const makeMsg = (uid: number, from: string, subject: string, body: string, extra = ""): ImapFetchedRaw => ({
    uid,
    internalDate: new Date(),
    source: Buffer.from(
      [
        `From: ${from}`,
        "To: admissions@example.com",
        `Subject: ${subject}`,
        `Message-ID: <imap-filter-${tag}-${uid}@example.org>`,
        ...(extra ? [extra] : []),
        'Content-Type: text/plain; charset="utf-8"',
        "",
        body,
      ].join("\r\n"),
      "utf8"
    ),
  });

  const batch: ImapFetchedRaw[] = [
    // 101: allowlisted sender -> MUST import
    makeMsg(101, allowedSender, `Allowed enquiry ${tag}`, "Hello, I want to enquire about Grade 1."),
    // 102: non-allowlisted stranger -> MUST ignore on staging
    makeMsg(102, blockedSender, `Stranger ${tag}`, "Hello from non-allowlisted sender."),
    // 103: own outbound header -> MUST ignore
    makeMsg(103, allowedSender, "Own echo", "Echoed outbound", "X-MEC-ONE-Outbound: 1"),
    // 104: staff account -> MUST ignore
    makeMsg(104, admin.email, "Internal staff note", "Staff email should be ignored."),
    // 105: bounce for our own outbound message -> MUST import even though mailer-daemon is not on allowlist
    makeMsg(
      105,
      "MAILER-DAEMON@hostinger.com",
      "Undelivered Mail Returned to Sender",
      `Diagnostic-Code: smtp; 550 5.1.1 User unknown\nFinal-Recipient: rfc822; ${bouncedRecip}\nOriginal-Message-ID: ${sentMsgId}`,
      `In-Reply-To: ${sentMsgId}`
    ),
  ];

  const fakeImap = createImapInboundMailboxProvider(() => ({
    mailbox: { uidValidity: testUidValidity, uidNext: 106 },
    async connect() {},
    async getMailboxLock() {
      return { release() {} };
    },
    async *fetch() {
      for (const m of batch) yield m;
    },
    async logout() {},
  }));

  setTestInboundMailboxProvider(fakeImap);
  try {
    await withEnv(
      {
        APP_ENV: "staging",
        INBOUND_MAILBOX_PROVIDER: "imap",
        EMAIL_ALLOWLIST: allowedSender,
        EMAIL_FROM_ADDRESS: "admissions@example.com",
        MAILBOX_USER: "admissions@example.com",
      },
      async () => {
        const res = await processInboundMailbox();
        assert.equal(res.fetched, 5);
        assert.equal(res.newEnquiries, 1, "Only the allowlisted sender creates a new enquiry");
      }
    );
  } finally {
    setTestInboundMailboxProvider(null);
  }

  // Verify stranger was NOT imported
  const strangerRows = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.fromEmail, blockedSender));
  assert.equal(strangerRows.length, 0, "Non-allowlisted sender must not be imported outside production");

  // Verify bounce DID block the bounced recipient address
  const [blockRow] = await db
    .select()
    .from(emailAddressBlocks)
    .where(eq(emailAddressBlocks.emailNormalised, bouncedRecip))
    .limit(1);
  assert.ok(blockRow, "Bounce for our own outbound message must be processed even if mailer-daemon is not on allowlist");
});

test("6b-4 Extra fixes 1, 2, 3: held draft returns to queued on Edit child; waiting-reply wording; phone nav links", async () => {
  const admin = await getAdmin();
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);
  await updateSequence(starter.id, { isActive: true }, admin);

  const [grade] = await db
    .select({ id: grades.id })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(eq(grades.isActive, true))
    .orderBy(asc(sections.sortOrder), asc(grades.sortOrder))
    .limit(1);
  const [intake] = await db
    .select({ id: intakes.id })
    .from(intakes)
    .where(eq(intakes.isActive, true))
    .limit(1);

  // Fix 1: rebuildWaitingSequenceDraftsForApplication returns scheduled/held draft back to queued
  const enq1 = await createEnquiry(
    {
      channel: "website",
      phone: `+254792${String(Math.floor(100000 + Math.random() * 899999))}`,
      guardianName: `Parent Held ${Date.now()}`,
      guardianEmail: `held.${Date.now()}@example.invalid`,
      childName: "Child OldName",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  const [g1] = await db.select().from(guardians).where(eq(guardians.familyId, enq1.familyId)).limit(1);
  const enrol1 = await startSequenceForApplication(
    { familyId: enq1.familyId, applicationId: enq1.applicationId, sequenceId: starter.id, guardianId: g1.id },
    admin
  );
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol1.id));
  await processDueSequenceDrafts(new Date());

  const [draft1] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol1.id))
    .limit(1);

  // Simulate already released and held for quiet hours
  await db
    .update(outboundMessages)
    .set({
      status: "scheduled",
      scheduledReason: "quiet_hours",
      scheduledAfter: new Date(Date.now() + 3600_000),
      releasedBy: admin.id,
      releasedAt: new Date(),
    })
    .where(eq(outboundMessages.id, draft1.id));

  await updateChildApplicationDetails({
    applicationId: enq1.applicationId,
    childName: "Child NewName",
    actor: admin,
  });

  const [afterRebuild] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, draft1.id))
    .limit(1);
  assert.equal(afterRebuild.status, "queued", "Held sequence draft must return to queued when rebuilt");
  assert.equal(afterRebuild.scheduledReason, null);
  assert.equal(afterRebuild.scheduledAfter, null);
  assert.equal(afterRebuild.releasedBy, null);
  assert.ok(afterRebuild.body.includes("Child NewName"));

  // Fix 2: Releasing while an older parent email waits for our reply (enrolment still active)
  // must say "A parent's email is still waiting for our reply. Reply to them first." (NOT "was stopped")
  const [enrolStillActive] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrol1.id))
    .limit(1);
  assert.equal(enrolStillActive.status, "active");

  await db.insert(inboundEmails).values({
    provider: "fake",
    providerMessageId: `older-waiting-${Date.now()}`,
    fromEmail: g1.email!,
    subject: "Older unanswered question",
    bodyText: "Still waiting for your reply",
    receivedAt: new Date(Date.now() - 3600_000),
    familyId: enq1.familyId,
    applicationId: enq1.applicationId,
    status: "threaded",
    needsReply: true,
  });

  await assert.rejects(
    () =>
      releaseOutboundMessage(
        afterRebuild.id,
        {
          expectedContentHash: afterRebuild.contentHash ?? "",
          overrideQuietHours: true,
          overrideReason: "Test waiting reply wording",
        },
        admin
      ),
    /A parent's email is still waiting for our reply\. Reply to them first\./
  );

  // Fix 3: Phone header includes links to /qr-codes and /data-requests
  const appShellSrc = fs.readFileSync("src/components/layout/AppShell.tsx", "utf8");
  assert.match(appShellSrc, /showMobileQrCodes[\s\S]*href="\/qr-codes"/);
  assert.match(appShellSrc, /showMobileDataRequests[\s\S]*href="\/data-requests"/);

  await stopSequenceEnrolmentById(enrol1.id, "Cleanup", admin);
  await updateSequence(starter.id, { isActive: false }, admin);
});
