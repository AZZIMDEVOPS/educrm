import "../src/db/load-env";
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { and, eq, gte, inArray } from "drizzle-orm";
import { db } from "../src/db";
import {
  applications,
  children,
  digestDeliveries,
  digestRuns,
  emailOutbox,
  families,
  grades,
  guardians,
  intakes,
  mailboxConnections,
  users,
} from "../src/db/schema";
import {
  EmailSendError,
  setTestEmailProvider,
  type OutboundEmailPayload,
} from "../src/server/adapters/email-adapter";
import { encryptString } from "../src/server/crypto/file-crypto";
import type { SessionUser } from "../src/server/auth/session";
import { getDashboardData } from "../src/server/services/dashboard-service";
import {
  buildDigestFigures,
  getDigestOverview,
  previewWeeklyDigest,
  sendDueWeeklyDigest,
} from "../src/server/services/weekly-digest-service";

// A far-away Monday, so nothing else in the test database falls in these weeks.
const MONDAY = "2095-03-07";
const at = (time: string, day = MONDAY) => new Date(`${day}T${time}:00+03:00`);
const send = (now: Date) => sendDueWeeklyDigest(now, { skipMaintenance: true });
const figures = (now: Date) => buildDigestFigures(now, { skipMaintenance: true });

let previousDefaultIds: string[] = [];
let intakeId: string;
let grade: typeof grades.$inferSelect;
let leader: typeof users.$inferSelect;
let hoa: typeof users.$inferSelect;
const SUBJECT = "Admissions digest: 28 February to 6 March 2095";
const familyIds: string[] = [];
const extraUserIds: string[] = [];

async function addApplication(values: Partial<typeof applications.$inferInsert>) {
  const n = familyIds.length + 1;
  const [family] = await db
    .insert(families)
    .values({ displayName: `Digestfamily${n}`, status: "active" })
    .returning();
  familyIds.push(family.id);
  await db.insert(guardians).values({
    familyId: family.id,
    name: `Digestguardian${n}`,
    relationship: "mother",
    email: `digest.parent${n}@example.com`,
  });
  const [child] = await db
    .insert(children)
    .values({ familyId: family.id, name: `Digestchild${n}` })
    .returning();
  await db.insert(applications).values({
    reference: `DIG-${Date.now()}-${n}`,
    familyId: family.id,
    childId: child.id,
    intakeId,
    sectionId: grade.sectionId,
    gradeId: grade.id,
    stage: "new",
    firstChannel: "website",
    firstSourceLabel: "Website form",
    createdAt: at("10:00", "2095-03-02"),
    ...values,
  });
}

async function addOffers(count: number, expiresAt: Date) {
  for (let i = 0; i < count; i++) {
    await addApplication({ stage: "offer_issued", offerExpiresAt: expiresAt });
  }
}

async function addUser(role: "leadership" | "head_of_admissions", status: "active" | "deactivated") {
  const [u] = await db
    .insert(users)
    .values({ name: `Digest ${role}`, email: `digest-${extraUserIds.length}-${Date.now()}@mec-test.local`, role, status })
    .returning();
  extraUserIds.push(u.id);
  return u;
}

before(async () => {
  previousDefaultIds = (
    await db.select({ id: intakes.id }).from(intakes).where(eq(intakes.isDefault, true))
  ).map((i) => i.id);
  await db.update(intakes).set({ isDefault: false });
  const [intake] = await db
    .insert(intakes)
    .values({ name: "Digest test intake", year: 2095, term: 3, isDefault: true, isActive: true })
    .onConflictDoUpdate({
      target: [intakes.year, intakes.term],
      set: { isDefault: true, isActive: true },
    })
    .returning();
  intakeId = intake.id;
  [grade] = await db.select().from(grades).limit(1);
  [leader] = await db.select().from(users).where(eq(users.email, "leadership@mec-test.local"));
  [hoa] = await db.select().from(users).where(eq(users.email, "mercy.wambui@mec-test.local"));
});

beforeEach(async () => {
  setTestEmailProvider(null);
  await db.delete(digestRuns).where(gte(digestRuns.weekStart, "2095-01-01"));
  await db.delete(emailOutbox).where(eq(emailOutbox.subject, SUBJECT));
  await db.delete(families).where(inArray(families.id, familyIds.splice(0)));
  await db.delete(users).where(inArray(users.id, extraUserIds.splice(0)));
});

after(async () => {
  setTestEmailProvider(null);
  await db.delete(digestRuns).where(gte(digestRuns.weekStart, "2095-01-01"));
  await db.delete(emailOutbox).where(eq(emailOutbox.subject, SUBJECT));
  await db.delete(families).where(inArray(families.id, familyIds));
  await db.delete(users).where(inArray(users.id, extraUserIds));
  await db.update(intakes).set({ isDefault: false, isActive: false }).where(eq(intakes.id, intakeId));
  if (previousDefaultIds.length > 0) {
    await db.update(intakes).set({ isDefault: true }).where(inArray(intakes.id, previousDefaultIds));
  }
});

test("digest figures equal the Dashboard that Leadership opens", async () => {
  await addApplication({ createdAt: at("23:50", "2095-03-06") }); // Sunday night: last week
  await addApplication({ createdAt: at("00:10") }); // Monday morning: this week
  await addApplication({ createdAt: at("10:00", "2095-02-23") }); // the week before
  await addApplication({ stage: "enrolled" });
  await addApplication({
    firstResponseStatus: "measured",
    firstResponseDueAt: at("12:00", "2095-03-02"),
    firstRespondedAt: at("11:00", "2095-03-02"),
    firstResponseWorkingMins: 60,
  });
  for (let i = 0; i < 5; i++) {
    await addApplication({
      firstResponseStatus: "measured",
      firstResponseDueAt: at("12:00", "2095-03-02"),
    });
  }
  await addOffers(6, at("17:00", "2095-04-01"));

  const f = await figures(at("07:00"));
  const viewer: SessionUser = {
    id: leader.id,
    name: leader.name,
    email: leader.email,
    role: "leadership",
    sectionSlugs: [],
    totpEnabled: false,
    sessionId: "test",
    twoFactorVerified: true,
  };
  const d = await getDashboardData(viewer, { now: at("07:00"), skipMaintenance: true });

  assert.equal(f.intakeName, "Digest test intake");
  assert.equal(f.enquiriesTotal, d.summary.enquiries);
  assert.equal(f.enquiriesTotal, 16);
  const bar = (week: string) => d.weeklyEnquiries.weeks.find((w) => w.weekStart === week)?.count;
  assert.equal(f.enquiriesLastWeek, bar("2095-02-28"));
  assert.equal(f.enquiriesLastWeek, 14);
  assert.equal(f.enquiriesWeekBefore, bar("2095-02-21"));
  assert.equal(f.enquiriesWeekBefore, 1);
  for (const row of f.funnel) {
    const same = d.funnel?.rows.find((r) => r.label === row.label);
    assert.equal(row.count, same?.count, row.label);
    assert.equal(row.pctOfEnquiries, same?.pctOfEnquiries, row.label);
  }
  assert.equal(f.answeredWithinTarget, d.summary.answeredWithinTargetLabel);
  assert.equal(f.answeredWithinTarget, "17%");
  assert.equal(f.medianFirstReply, "1 hr");
  assert.equal(f.targetsMissed, "5");
  assert.equal(f.overdueFollowUps, d.summary.overdueFollowUps);
  assert.equal(f.offersOutstanding, "6");
  assert.deepEqual(
    f.places.map((p) => p.left),
    d.placesLeft?.rows.map((r) => r.shortDisplayLeft)
  );
});

test("small counts of offers and missed targets cannot be read or worked out", async () => {
  const soon = at("17:00", "2095-03-11");
  const later = at("17:00", "2095-04-01");

  await addOffers(4, later);
  await addApplication({
    firstResponseStatus: "measured",
    firstResponseDueAt: at("12:00", "2095-03-02"),
  });
  let f = await figures(at("07:00"));
  assert.equal(f.offersOutstanding, "Fewer than 5");
  assert.equal(f.offersEndingThisWeek, "0");
  assert.equal(f.targetsMissed, "Fewer than 5");
  assert.equal(f.hasHiddenCounts, true);

  await addOffers(5, soon); // 9 in total: an exact 5 would give away the other 4
  f = await figures(at("07:00"));
  assert.equal(f.offersOutstanding, "9");
  assert.equal(f.offersEndingThisWeek, "Hidden");

  await addOffers(1, later); // 10 in total, 5 and 5
  f = await figures(at("07:00"));
  assert.equal(f.offersEndingThisWeek, "5");
});

test("sent once per person, only to active Leadership and Head of Admissions, with no names", async () => {
  await addOffers(1, at("17:00", "2095-04-01"));
  await addUser("leadership", "deactivated");

  assert.equal((await send(at("06:59"))).outcome, "not_due");
  // Two jobs at the same moment.
  const both = await Promise.all([send(at("07:00")), send(at("07:00"))]);
  assert.equal(both[0].sent + both[1].sent, 2);
  assert.equal((await send(at("07:15"))).sent, 0);

  const sent = await db
    .select()
    .from(emailOutbox)
    .where(eq(emailOutbox.subject, SUBJECT));
  assert.deepEqual(sent.map((e) => e.toEmail).sort(), [leader.email, hoa.email].sort());
  for (const e of sent) {
    assert.doesNotMatch(`${e.bodyText} ${e.bodyHtml}`, /Digestfamily|Digestchild|Digestguardian/);
    for (const u of await db.select({ name: users.name }).from(users)) {
      assert.ok(!e.bodyHtml?.includes(u.name), `The digest names ${u.name}`);
    }
    assert.match(e.bodyText, /Calculated on 7 Mar 2095, 7:00 AM/);
  }

  // Someone who joins later in the week waits for the next digest.
  await addUser("leadership", "active");
  assert.equal((await send(at("08:00"))).sent, 0);
});

test("goes out late after an outage, but not at night or late in the week", async () => {
  setTestEmailProvider({
    name: "test",
    sendEmail: async () => ({
      externalMessageId: "x",
      provider: "test",
      deliveryMode: "outbox",
      sentAt: new Date(),
    }),
    fetchInboundSince: async () => [],
  });
  assert.equal((await send(at("21:00"))).outcome, "not_due");
  assert.equal((await send(at("08:00", "2095-03-10"))).outcome, "not_due"); // Thursday
  assert.equal((await send(at("20:45", "2095-03-09"))).sent, 2); // Wednesday
  const [run] = await db.select().from(digestRuns).where(eq(digestRuns.weekStart, MONDAY));
  assert.equal(run.figuresJson.lastWeekStart, "2095-02-28");
});

test("a refused email is retried with the same figures; an uncertain one is never sent again", async () => {
  const calls: OutboundEmailPayload[] = [];
  let leaderFails = true;
  setTestEmailProvider({
    name: "test",
    sendEmail: async (payload) => {
      calls.push(payload);
      if (payload.to === hoa.email) throw new EmailSendError("Timed out", "uncertain_delivery");
      if (leaderFails) throw new EmailSendError("Refused", "rejected_before_accept");
      return { externalMessageId: "x", provider: "test", deliveryMode: "outbox", sentAt: new Date() };
    },
    fetchInboundSince: async () => [],
  });

  const first = await send(at("07:00"));
  assert.deepEqual([first.sent, first.failed, first.uncertain], [0, 1, 1]);

  leaderFails = false;
  await addApplication({}); // changes the figures, but not the digest of this week
  const second = await send(at("07:15"));
  assert.deepEqual([second.sent, second.failed, second.uncertain], [1, 0, 0]);
  assert.equal((await send(at("07:30"))).sent, 0);

  assert.equal(calls.filter((c) => c.to === hoa.email).length, 1);
  const toLeader = calls.filter((c) => c.to === leader.email);
  assert.equal(toLeader.length, 2);
  assert.equal(toLeader[0].bodyText, toLeader[1].bodyText);
});

test("a send cut off half-way counts as uncertain, and a person who left is skipped", async () => {
  const leaver = await addUser("leadership", "active");
  setTestEmailProvider({
    name: "test",
    sendEmail: async () => {
      throw new EmailSendError("Refused", "rejected_before_accept");
    },
    fetchInboundSince: async () => [],
  });
  assert.equal((await send(at("07:00"))).failed, 3);

  await db.update(users).set({ status: "deactivated" }).where(eq(users.id, leaver.id));
  await db
    .update(digestDeliveries)
    .set({ status: "sending", claimedAt: new Date(Date.now() - 60 * 60 * 1000) })
    .where(and(eq(digestDeliveries.weekStart, MONDAY), eq(digestDeliveries.userId, hoa.id)));
  setTestEmailProvider(null);
  const res = await send(at("07:15"));
  assert.deepEqual([res.sent, res.uncertain], [1, 1]);

  const statusOf = new Map(
    (
      await db.select().from(digestDeliveries).where(eq(digestDeliveries.weekStart, MONDAY))
    ).map((d) => [d.userId, d.status])
  );
  assert.equal(statusOf.get(leaver.id), "skipped");
  assert.equal(statusOf.get(hoa.id), "uncertain");
  assert.equal(statusOf.get(leader.id), "sent");
});

test("the connected mailbox is used for allowlisted people only, and bad settings are retried", async (t) => {
  const saved = await db.select().from(mailboxConnections);
  const envKeys = ["APP_ENV", "EMAIL_DELIVERY_MODE", "EMAIL_ALLOWLIST"] as const;
  const savedEnv = envKeys.map((k) => [k, process.env[k]] as const);
  t.after(async () => {
    for (const [k, v] of savedEnv) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await db.delete(mailboxConnections);
    if (saved.length > 0) await db.insert(mailboxConnections).values(saved);
  });
  process.env.APP_ENV = "staging";
  process.env.EMAIL_DELIVERY_MODE = "live";
  process.env.EMAIL_ALLOWLIST = leader.email;

  const gmailCalls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    gmailCalls.push(url);
    const { raw } = JSON.parse(String(init.body));
    assert.match(Buffer.from(raw, "base64url").toString(), new RegExp(`^To: ${leader.email}`, "m"));
    return Response.json({ id: "gmail-1" });
  });

  // A mail server on the private network is refused before anything is sent.
  await db.delete(mailboxConnections);
  await db.insert(mailboxConnections).values({
    provider: "imap_smtp",
    mailboxAddress: "admissions@example.org",
    smtpHost: "127.0.0.1",
    smtpPort: 465,
    passwordEncrypted: encryptString("x"),
  });
  const first = await send(at("07:00"));
  assert.deepEqual([first.sent, first.failed, first.uncertain], [1, 1, 0]);

  await db.update(mailboxConnections).set({
    provider: "google_workspace",
    googleClientId: "client",
    googleClientSecretEncrypted: encryptString("secret"),
    googleRefreshTokenEncrypted: encryptString("refresh"),
    googleAccessTokenEncrypted: encryptString("access"),
    googleTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  const second = await send(at("07:15"));
  assert.deepEqual([second.sent, second.failed, second.uncertain], [1, 0, 0]);
  assert.deepEqual(gmailCalls, ["https://gmail.googleapis.com/gmail/v1/users/me/messages/send"]);

  const modeOf = new Map(
    (
      await db.select().from(digestDeliveries).where(eq(digestDeliveries.weekStart, MONDAY))
    ).map((d) => [d.userId, d.deliveryMode])
  );
  assert.equal(modeOf.get(leader.id), "live");
  assert.equal(modeOf.get(hoa.id), "outbox");
  const captured = await db.select().from(emailOutbox).where(eq(emailOutbox.subject, SUBJECT));
  assert.deepEqual(captured.map((e) => e.toEmail), [hoa.email]);
});

test("Settings shows recipients and the preview without sending anything", async () => {
  const before = await db.$count(emailOutbox);
  const preview = await previewWeeklyDigest();
  assert.match(preview.html, /Open the Dashboard/);
  const overview = await getDigestOverview();
  assert.ok(overview.recipients.every((r) => ["leadership", "head_of_admissions"].includes(r.role)));
  assert.ok(overview.recipients.some((r) => r.id === leader.id));
  assert.equal(await db.$count(emailOutbox), before);
  assert.equal(await db.$count(digestRuns, eq(digestRuns.weekStart, MONDAY)), 0);
});
