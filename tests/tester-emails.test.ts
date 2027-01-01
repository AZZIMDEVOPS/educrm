import "../src/db/load-env";
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import {
  auditLogs,
  inboundEmails,
  mailboxConnections,
  systemSettings,
  users,
} from "../src/db/schema";
import { setTestInboundMailboxProvider } from "../src/server/adapters/inbound-mailbox-adapter";
import { encryptString } from "../src/server/crypto/file-crypto";
import type { SessionUser } from "../src/server/auth/session";
import {
  getMailboxSyncStatus,
  processInboundMailbox,
} from "../src/server/services/inbound-email-service";
import {
  getCurrentEmailDeliveryStatus,
  getMailboxConnectionForAdmin,
  resolveEmailProviderForRecipientAsync,
  sendMailboxTestEmail,
} from "../src/server/services/mailbox-connection-service";
import {
  addTesterEmail,
  getTesterEmails,
  removeTesterEmail,
} from "../src/server/services/tester-emails-service";

const TESTER = "tester.one@example.org";
const SERVER_TESTER = "server.tester@example.org";
const STRANGER = "stranger@example.org";
const ENV_KEYS = [
  "APP_ENV",
  "EMAIL_PROVIDER",
  "EMAIL_DELIVERY_MODE",
  "EMAIL_ALLOWLIST",
  "INBOUND_MAILBOX_PROVIDER",
] as const;

const savedEnv = ENV_KEYS.map((k) => [k, process.env[k]] as const);
let savedMailboxes: Array<typeof mailboxConnections.$inferSelect> = [];
let savedSetting: Array<typeof systemSettings.$inferSelect> = [];
let admin: SessionUser;

async function actor(email: string): Promise<SessionUser> {
  const [u] = await db.select().from(users).where(eq(users.email, email));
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

const modeFor = async (email: string) =>
  (await resolveEmailProviderForRecipientAsync(email)).deliveryMode;

before(async () => {
  admin = await actor("admin@mec-test.local");
  savedMailboxes = await db.select().from(mailboxConnections);
  savedSetting = await db.select().from(systemSettings).where(eq(systemSettings.key, "tester_emails"));
});

beforeEach(async () => {
  process.env.APP_ENV = "staging";
  process.env.EMAIL_PROVIDER = "outbox";
  process.env.EMAIL_DELIVERY_MODE = "live";
  process.env.EMAIL_ALLOWLIST = "";
  process.env.INBOUND_MAILBOX_PROVIDER = "fake";
  await db.delete(systemSettings).where(eq(systemSettings.key, "tester_emails"));
  await db.delete(mailboxConnections);
  await db.insert(mailboxConnections).values({
    provider: "google_workspace",
    mailboxAddress: "admissions@example.org",
    googleClientId: "client",
    googleClientSecretEncrypted: encryptString("secret"),
    googleRefreshTokenEncrypted: encryptString("refresh"),
  });
});

after(async () => {
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await db.delete(mailboxConnections);
  if (savedMailboxes.length > 0) await db.insert(mailboxConnections).values(savedMailboxes);
  await db.delete(systemSettings).where(eq(systemSettings.key, "tester_emails"));
  if (savedSetting.length > 0) await db.insert(systemSettings).values(savedSetting);
});

test("only a Super Admin can change the tester emails, and each change is logged", async () => {
  for (const email of [
    "mercy.wambui@mec-test.local",
    "faith.achieng@mec-test.local",
    "reception@mec-test.local",
    "marketing@mec-test.local",
    "leadership@mec-test.local",
  ]) {
    const other = await actor(email);
    await assert.rejects(addTesterEmail(TESTER, other), { status: 403 });
    await assert.rejects(removeTesterEmail(TESTER, other), { status: 403 });
  }
  assert.deepEqual(await getTesterEmails(), []);

  await addTesterEmail(`  ${TESTER.toUpperCase()} `, admin);
  await removeTesterEmail(TESTER, admin);
  const logs = await db
    .select()
    .from(auditLogs)
    .where(inArray(auditLogs.action, ["tester_email.added", "tester_email.removed"]))
    .orderBy(desc(auditLogs.createdAt))
    .limit(2);
  assert.deepEqual(
    logs.map((l) => [l.action, l.userId, l.beforeJson, l.afterJson]),
    [
      ["tester_email.removed", admin.id, { addresses: [TESTER] }, { addresses: [] }],
      ["tester_email.added", admin.id, { addresses: [] }, { addresses: [TESTER] }],
    ]
  );
});

test("only single full addresses are accepted, and a changed row cannot widen the list", async () => {
  for (const bad of ["*", "@example.org", "*@example.org", "example.org", "a@example.org, b@example.org", ""]) {
    await assert.rejects(addTesterEmail(bad, admin), /one full email address/, bad);
  }
  await addTesterEmail(TESTER, admin);
  await assert.rejects(addTesterEmail(TESTER, admin), /already on the list/);

  await db
    .update(systemSettings)
    .set({ value: { addresses: ["*", "@example.org", TESTER] } })
    .where(eq(systemSettings.key, "tester_emails"));
  assert.deepEqual(await getTesterEmails(), [TESTER]);
  assert.equal(await modeFor(STRANGER), "outbox");
});

test("the list stops at 25 addresses", async () => {
  const addresses = Array.from({ length: 25 }, (_, i) => `t${i}@example.org`);
  await addTesterEmail(TESTER, admin);
  await db
    .update(systemSettings)
    .set({ value: { addresses } })
    .where(eq(systemSettings.key, "tester_emails"));
  await assert.rejects(addTesterEmail(TESTER, admin), /can hold 25/);
});

test("two additions at the same moment are both kept", async () => {
  await Promise.all(["a", "b", "c", "d"].map((n) => addTesterEmail(`${n}@example.org`, admin)));
  assert.equal((await getTesterEmails()).length, 4);
});

test("tester emails join EMAIL_ALLOWLIST at once; everyone else stays in the test outbox", async () => {
  assert.equal((await getCurrentEmailDeliveryStatus()).effectiveMode, "outbox");
  process.env.EMAIL_ALLOWLIST = `${SERVER_TESTER},*`;
  await addTesterEmail(TESTER, admin);

  assert.equal(await modeFor(TESTER), "live");
  assert.equal(await modeFor(SERVER_TESTER), "live");
  assert.equal(await modeFor(STRANGER), "outbox");

  const status = await getCurrentEmailDeliveryStatus();
  assert.equal(status.effectiveMode, "live");
  assert.deepEqual([...status.allowlistEntries].sort(), [SERVER_TESTER, TESTER]);
  const { envSafety } = await getMailboxConnectionForAdmin(admin);
  assert.equal(envSafety.effectiveMode, "live");
  assert.deepEqual(envSafety.testerEmails, [TESTER]);
  assert.deepEqual(envSafety.serverAllowlist, [SERVER_TESTER]);

  await assert.rejects(sendMailboxTestEmail(STRANGER, admin), /only go to a tester/);

  await removeTesterEmail(TESTER, admin);
  assert.equal(await modeFor(TESTER), "outbox");
});

test("the list sends nothing while the server is in outbox mode, or in production", async () => {
  await addTesterEmail(TESTER, admin);
  process.env.EMAIL_DELIVERY_MODE = "outbox";
  assert.equal(await modeFor(TESTER), "outbox");
  assert.equal((await getCurrentEmailDeliveryStatus()).effectiveMode, "outbox");

  process.env.EMAIL_DELIVERY_MODE = "live";
  process.env.APP_ENV = "production";
  assert.equal(await modeFor(TESTER), "outbox");
  const status = await getCurrentEmailDeliveryStatus();
  assert.equal(status.effectiveMode, "outbox");
  assert.deepEqual(status.allowlistEntries, []);
  await assert.rejects(sendMailboxTestEmail(TESTER, admin), /locked in production/);
});

test("incoming email is brought in from testers only, and Settings shows that receiving is on", async (t) => {
  const stamp = Date.now();
  const tester = `parent.${stamp}@example.org`;
  const stranger = `unknown.${stamp}@example.org`;
  await addTesterEmail(tester, admin);
  assert.equal((await getMailboxSyncStatus(admin)).receivingEnabled, true);

  t.after(() => setTestInboundMailboxProvider(null));
  setTestInboundMailboxProvider({
    name: "google_workspace",
    fetchNewMessages: async () => ({
      nextCursor: null,
      items: [tester, stranger].map((fromEmail) => ({
        providerMessageId: `m-${fromEmail}`,
        rfcMessageId: `<${fromEmail}>`,
        inReplyTo: null,
        references: [],
        fromEmail,
        fromName: "Test Parent",
        toEmail: "admissions@example.org",
        subject: "Admission for my child",
        bodyText: "Hello, I would like to ask about admission for my child.",
        headers: {},
        receivedAt: new Date(),
      })),
    }),
  });
  const res = await processInboundMailbox();
  assert.equal(res.fetched, 2);
  const kept = await db
    .select({ from: inboundEmails.fromEmail })
    .from(inboundEmails)
    .where(inArray(inboundEmails.fromEmail, [tester, stranger]));
  assert.deepEqual(kept, [{ from: tester }]);
});
