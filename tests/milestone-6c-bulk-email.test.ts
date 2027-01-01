import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "../src/db";
import {
  activities,
  emailAddressBlocks,
  emailOutbox,
  families,
  grades,
  guardians,
  intakes,
  mailboxConnections,
  outboundMessages,
  sections,
  templates,
  users,
} from "../src/db/schema";
import { encryptString } from "../src/server/crypto/file-crypto";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";
import { ForbiddenError } from "../src/server/services/family-service";
import {
  attemptDispatchMessage,
  syncEmailOptOutOnStaffStop,
} from "../src/server/services/message-service";
import {
  cancelBulkEmailBatch,
  createBulkEmailBatch,
  getBulkEmailBatch,
  getBulkEmailBatchSize,
  getBulkEmailMeta,
  previewBulkEmail,
  processBulkEmailBatches,
  releaseBulkEmailBatch,
  setBulkEmailBatchSize,
} from "../src/server/services/bulk-email-service";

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

function makePhone(suffix: number): string {
  return `+25478${String(1000000 + (suffix % 8999999))}`;
}

test("6c Bulk email: RBAC allows Head of Admissions and Super Admin only", async () => {
  const hoa = await getActorByEmail("mercy.wambui@mec-test.local");
  const admin = await getActorByEmail("admin@mec-test.local");
  const denied = [
    await getActorByEmail("faith.achieng@mec-test.local"), // admissions_officer
    await getActorByEmail("reception@mec-test.local"), // front_office
    await getActorByEmail("marketing@mec-test.local"), // marketing
    await getActorByEmail("leadership@mec-test.local"), // leadership
  ];

  // Allowed roles succeed
  const metaHoa = await getBulkEmailMeta(hoa);
  assert.ok(Array.isArray(metaHoa.templates));
  const metaAdmin = await getBulkEmailMeta(admin);
  assert.ok(Array.isArray(metaAdmin.templates));

  // All other roles get ForbiddenError (403)
  for (const actor of denied) {
    await assert.rejects(() => getBulkEmailMeta(actor), ForbiddenError);
    await assert.rejects(
      () => previewBulkEmail({ templateKey: "any", filters: {} }, actor),
      ForbiddenError
    );
    await assert.rejects(
      () => createBulkEmailBatch({ templateKey: "any", filters: {} }, actor),
      ForbiddenError
    );
    await assert.rejects(() => setBulkEmailBatchSize(25, actor), ForbiddenError);
  }
});

test("6c Bulk email: filters, EN/SW language, marketing consent, exclusions, dedup, release, quiet hours, batched overlap-safe send, stop-recheck, history, and cancel", async () => {
  const hoa = await getActorByEmail("mercy.wambui@mec-test.local");
  const tag = `bulk6c-${Date.now().toString(36)}`;
  const uniqueSeed = Math.floor(Math.random() * 500000);

  const [grade] = await db
    .select({ id: grades.id, sectionId: grades.sectionId })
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
  assert.ok(grade && intake);

  // Create approved EN + SW marketing templates and an approved service template
  const mktKey = `bulk_mkt_${tag}`;
  const svcKey = `bulk_svc_${tag}`;
  await db.insert(templates).values([
    {
      slug: mktKey,
      name: `Open Day Invite ${tag}`,
      language: "en",
      category: "marketing",
      subject: "Open Day for {{child_name}}",
      body: "Dear {{guardian_name}}, join us for {{child_name}}.",
      version: 1,
      isActive: true,
      approvalStatus: "approved",
      approvedBy: hoa.id,
      approvedAt: new Date(),
      createdBy: hoa.id,
    },
    {
      slug: mktKey,
      name: `Mwaliko wa Siku ya Wazi ${tag}`,
      language: "sw",
      category: "marketing",
      subject: "Siku ya Wazi kwa {{child_name}}",
      body: "Habari {{guardian_name}}, karibu kwa {{child_name}}.",
      version: 1,
      isActive: true,
      approvalStatus: "approved",
      approvedBy: hoa.id,
      approvedAt: new Date(),
      createdBy: hoa.id,
    },
    {
      slug: svcKey,
      name: `Admissions Update ${tag}`,
      language: "en",
      category: "service",
      subject: "Update for {{child_name}}",
      body: "Hello {{guardian_name}}, update for {{child_name}}.",
      version: 1,
      isActive: true,
      approvalStatus: "approved",
      approvedBy: hoa.id,
      approvedAt: new Date(),
      createdBy: hoa.id,
    },
  ]);

  const makeFam = async (opts: {
    idx: number;
    email?: string;
    marketingConsent: boolean;
    lang?: "en" | "sw";
    flagSibling?: boolean;
  }) => {
    const enq = await createEnquiry(
      {
        channel: "website",
        phone: makePhone(uniqueSeed + opts.idx),
        guardianName: `Parent ${opts.idx} ${tag}`,
        guardianEmail: opts.email,
        childName: `Child ${opts.idx} ${tag}`,
        gradeId: grade.id,
        intakeId: intake.id,
        admissionsServiceConsent: true,
        marketingConsent: opts.marketingConsent,
      },
      hoa
    );
    await db
      .update(families)
      .set({
        tags: [tag],
        flags: opts.flagSibling ? { siblingAtMec: true } : {},
      })
      .where(eq(families.id, enq.familyId));
    const [g] = await db
      .select()
      .from(guardians)
      .where(eq(guardians.familyId, enq.familyId))
      .limit(1);
    if (opts.lang && g) {
      await db
        .update(guardians)
        .set({ preferredLanguage: opts.lang })
        .where(eq(guardians.id, g.id));
    }
    return { ...enq, guardianId: g.id };
  };

  const emailEn = `en.${tag}@example.org`;
  const emailSw = `sw.${tag}@example.org`;
  const emailNoMkt = `nomkt.${tag}@example.org`;
  const emailStopped = `stopped.${tag}@example.org`;
  const emailBounced = `bounced.${tag}@example.org`;
  const emailExtra = `extra.${tag}@example.org`;

  const fEn = await makeFam({ idx: 1, email: emailEn, marketingConsent: true, lang: "en", flagSibling: true });
  const fSw = await makeFam({ idx: 2, email: emailSw, marketingConsent: true, lang: "sw" });
  const fExtra = await makeFam({ idx: 3, email: emailExtra, marketingConsent: true, lang: "en" });
  // Duplicate email address -> must be deduplicated to 1 email per address
  await makeFam({ idx: 4, email: emailEn, marketingConsent: true, lang: "en" });
  // No marketing consent -> excluded from marketing, included in service
  await makeFam({ idx: 5, email: emailNoMkt, marketingConsent: false, lang: "en" });
  // Missing email
  await makeFam({ idx: 6, email: undefined, marketingConsent: true, lang: "en" });
  // Stopped guardian
  const fStopped = await makeFam({ idx: 7, email: emailStopped, marketingConsent: true, lang: "en" });
  await syncEmailOptOutOnStaffStop(fStopped.guardianId, fStopped.familyId, emailStopped);
  // Bounced email
  await makeFam({ idx: 8, email: emailBounced, marketingConsent: true, lang: "en" });
  await db.insert(emailAddressBlocks).values({
    emailNormalised: emailBounced,
    smtpCode: "5.1.1",
    reason: "Hard bounce test",
  });
  // Merged family
  const fMerged = await makeFam({ idx: 9, email: `merged.${tag}@example.org`, marketingConsent: true });
  await db.update(families).set({ status: "merged" }).where(eq(families.id, fMerged.familyId));

  // 1. Preview marketing template filtered by tag -> 3 eligible (fEn, fSw, fExtra) and exact exclusion counts
  const mktPreview = await previewBulkEmail(
    { templateKey: mktKey, filters: { tags: [tag] } },
    hoa
  );
  assert.equal(
    mktPreview.recipientCount,
    3,
    `Only EN, SW, and Extra should qualify for marketing; excluded=${JSON.stringify(mktPreview.excludedByReason)}`
  );
  assert.equal(mktPreview.excludedByReason.duplicate_address, 1);
  assert.equal(mktPreview.excludedByReason.no_marketing_consent, 1);
  assert.equal(mktPreview.excludedByReason.missing_email, 1);
  assert.equal(mktPreview.excludedByReason.stopped, 1);
  assert.equal(mktPreview.excludedByReason.bounced, 1);
  assert.equal(mktPreview.excludedByReason.merged_family, 1);

  // Sample previews include BOTH English and Kiswahili with real merge fields
  const enSample = mktPreview.samplePreviews.find((s) => s.language === "en");
  const swSample = mktPreview.samplePreviews.find((s) => s.language === "sw");
  assert.ok(enSample && enSample.subject.includes(`Child 1 ${tag}`));
  assert.ok(swSample && swSample.subject.includes(`Siku ya Wazi kwa Child 2 ${tag}`));

  // Family flag filter narrows to only fEn (siblingAtMec)
  const flagPreview = await previewBulkEmail(
    { templateKey: mktKey, filters: { tags: [tag], familyFlags: ["siblingAtMec"] } },
    hoa
  );
  assert.equal(flagPreview.recipientCount, 1);

  // Service template includes the no-marketing-consent guardian too (4 eligible)
  const svcPreview = await previewBulkEmail(
    { templateKey: svcKey, filters: { tags: [tag] } },
    hoa
  );
  assert.equal(svcPreview.recipientCount, 4);

  // Ensure no leftover queued/scheduled bulk rows from any earlier interrupted run interfere
  await db
    .update(outboundMessages)
    .set({ status: "cancelled", cancelReason: "test setup cleanup" })
    .where(
      and(
        eq(outboundMessages.isBulk, true),
        inArray(outboundMessages.status, ["queued", "scheduled", "held_quiet_hours"])
      )
    );

  // 2. Create draft batch (nothing sends yet)
  const draft = await createBulkEmailBatch(
    { title: `Campaign ${tag}`, templateKey: mktKey, filters: { tags: [tag] } },
    hoa
  );
  assert.equal(draft.status, "draft");
  assert.equal(draft.recipientCount, 3);
  assert.equal(draft.counts.waiting, 3);
  assert.equal(draft.counts.sent, 0);

  // Releasing with wrong confirmedCount is refused
  await assert.rejects(
    () => releaseBulkEmailBatch(draft.id, { confirmedCount: 2 }, hoa),
    /confirm the exact recipient count/i
  );

  // 3. Release during quiet hours (22:00 Nairobi = 19:00 UTC on a normal weekday) -> held, sends 0
  const quietNight = new Date("2026-12-28T19:00:00Z"); // 22:00 EAT
  const released = await releaseBulkEmailBatch(
    draft.id,
    { confirmedCount: 3, now: quietNight },
    hoa
  );
  assert.equal(released.status, "released");
  assert.equal(released.counts.waiting, 3);

  const quietRun = await processBulkEmailBatches(quietNight, 40);
  assert.equal(quietRun.bulkSent, 0, "Quiet hours must prevent bulk sending");

  // 4. Before morning send, fSw opts out -> must be skipped on pre-send re-check!
  await syncEmailOptOutOnStaffStop(fSw.guardianId, fSw.familyId, emailSw);

  // 5. Configurable batch size + overlap-safe morning send (08:00 Nairobi = 05:00 UTC next day)
  const origSize = await getBulkEmailBatchSize();
  try {
    assert.equal(await setBulkEmailBatchSize(1, hoa), 1);
    const morning = new Date("2026-12-29T05:00:00Z"); // 08:00 EAT

    // Run TWO overlapping batch jobs in parallel with batch limit 1:
    // Atomic sendLockToken guarantees no email is EVER sent twice even if two runs overlap.
    const [r1, r2] = await Promise.all([
      processBulkEmailBatches(morning, 1),
      processBulkEmailBatches(morning, 1),
    ]);
    // Depending on DB lock timing, either both hit the same row (1 total) or the second picks up the next row (at most 2 total),
    // and in all cases NO recipient ever gets more than 1 email.
    assert.ok(r1.bulkSent + r2.bulkSent >= 1 && r1.bulkSent + r2.bulkSent <= 2);

    // Whichever rows the two runs took, finish the batch one email at a time.
    for (let i = 0; i < 3; i++) await processBulkEmailBatches(morning, 1);

    // Verify fEn received AT MOST 1 outbox entry (and if sent, includes stop link + family history)
    const outboxEn = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.toEmail, emailEn));
    const outboxExtra = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.toEmail, emailExtra));
    const outboxSw = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.toEmail, emailSw));
    assert.equal(outboxSw.length, 0, "Stopped guardian fSw must NEVER be sent an email");
    assert.ok(outboxEn.length <= 1, "fEn must never be sent twice");
    assert.ok(outboxExtra.length <= 1, "fExtra must never be sent twice");
    assert.ok(outboxEn.length + outboxExtra.length >= 1, "At least one eligible recipient was sent");

    const sentOutbox = outboxEn[0] ?? outboxExtra[0];
    assert.ok(sentOutbox.bodyText.includes("/stop/"), "Bulk email must include one-click stop link");

    const sentFamilyId = outboxEn.length === 1 ? fEn.familyId : fExtra.familyId;
    const histSent = await db
      .select()
      .from(activities)
      .where(and(eq(activities.familyId, sentFamilyId), eq(activities.type, "email")));
    assert.ok(histSent.length >= 1, "Sent bulk email must appear in family history");

    // All 3 marketing emails are now terminal (2 sent, 1 skipped via stop) -> batch is completed!
    const doneState = await getBulkEmailBatch(draft.id, hoa);
    assert.equal(doneState.status, "completed");
    assert.equal(doneState.counts.sent, 2);
    assert.equal(doneState.counts.skipped, 1);
    assert.equal(doneState.counts.waiting, 0);

    // 6. Test batch-size throttling + cancelling remaining unsent emails on a second batch (service template)
    const svcDraft = await createBulkEmailBatch(
      { title: `Service ${tag}`, templateKey: svcKey, filters: { tags: [tag] } },
      hoa
    );
    assert.equal(svcDraft.recipientCount, 3, "fEn, fExtra, and fNoMkt qualify (fSw is now stopped)");
    await releaseBulkEmailBatch(svcDraft.id, { confirmedCount: 3, now: morning }, hoa);

    // Dispatch strictly 1 email via batch size 1 -> 1 sent, 2 still waiting
    const oneRes = await processBulkEmailBatches(morning, 1);
    assert.equal(oneRes.bulkSent, 1);
    const midSvc = await getBulkEmailBatch(svcDraft.id, hoa);
    assert.equal(midSvc.status, "sending");
    assert.equal(midSvc.counts.sent, 1);
    assert.equal(midSvc.counts.waiting, 2);

    // Cancel remaining 2 -> 1 stays sent, 0 waiting, 2 skipped
    const cancelled = await cancelBulkEmailBatch(svcDraft.id, "Event postponed", hoa);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.counts.sent, 1, "Already-sent email must stay sent");
    assert.equal(cancelled.counts.waiting, 0, "No emails left waiting after cancel");
    assert.equal(cancelled.counts.skipped, 2, "Cancelled remaining counted as skipped");

    // Confirm outbound_messages rows have isBulk = true and bulkBatchId = draft.id
    const msgRows = await db
      .select()
      .from(outboundMessages)
      .where(eq(outboundMessages.bulkBatchId, draft.id));
    assert.equal(msgRows.length, 3);
    assert.ok(msgRows.every((m) => m.isBulk === true && m.bulkBatchId === draft.id));
  } finally {
    await setBulkEmailBatchSize(origSize, hoa);
  }
});

test("6c Bulk email: grades are listed by section, then grade", async () => {
  const meta = await getBulkEmailMeta(await getActorByEmail("mercy.wambui@mec-test.local"));
  const expected = await db
    .select({ name: grades.name })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(eq(grades.isActive, true))
    .orderBy(asc(sections.sortOrder), asc(grades.sortOrder));
  const names = meta.grades.map((g) => g.name);
  assert.deepEqual(names, expected.map((g) => g.name));
  assert.ok(names.indexOf("Playgroup") < names.indexOf("Grade 1"));
  assert.ok(names.indexOf("Grade 7") < names.indexOf("Grade 10"));
});

test("mailbox settings that cannot be used count as a refused send: retried, and stopped by a cancel", async (t) => {
  const hoa = await getActorByEmail("mercy.wambui@mec-test.local");
  const tag = `bulkmbx-${Date.now().toString(36)}`;
  const seed = Math.floor(Math.random() * 500000);
  const emails = [1, 2, 3].map((n) => `p${n}.${tag}@example.org`);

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

  await db.insert(templates).values({
    slug: tag,
    name: tag,
    language: "en",
    category: "service",
    subject: "Update for {{child_name}}",
    body: "Hello {{guardian_name}}.",
    version: 1,
    isActive: true,
    approvalStatus: "approved",
    approvedBy: hoa.id,
    approvedAt: new Date(),
    createdBy: hoa.id,
  });
  const [grade] = await db.select().from(grades).where(eq(grades.isActive, true)).limit(1);
  const [intake] = await db.select().from(intakes).where(eq(intakes.isActive, true)).limit(1);
  for (const [i, email] of emails.entries()) {
    const enq = await createEnquiry(
      {
        channel: "website",
        phone: makePhone(seed + i),
        guardianName: `Parent ${i} ${tag}`,
        guardianEmail: email,
        childName: `Child ${i} ${tag}`,
        gradeId: grade.id,
        intakeId: intake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      hoa
    );
    await db.update(families).set({ tags: [tag] }).where(eq(families.id, enq.familyId));
  }

  const morning = new Date("2026-12-29T05:00:00Z"); // 08:00 EAT
  const batch = await createBulkEmailBatch(
    { title: tag, templateKey: tag, filters: { tags: [tag] } },
    hoa
  );
  await releaseBulkEmailBatch(batch.id, { confirmedCount: 3, now: morning }, hoa);

  // A mail server on the private network is refused while the mailbox is being set up to send.
  process.env.APP_ENV = "staging";
  process.env.EMAIL_DELIVERY_MODE = "live";
  process.env.EMAIL_ALLOWLIST = emails.join(",");
  await db.delete(mailboxConnections);
  await db.insert(mailboxConnections).values({
    provider: "imap_smtp",
    mailboxAddress: "admissions@example.org",
    smtpHost: "127.0.0.1",
    smtpPort: 465,
    passwordEncrypted: encryptString("x"),
  });

  // The first fault does not stop the run: the second email is tried too.
  const run = await processBulkEmailBatches(morning, 2);
  assert.equal(run.bulkFailed, 2);
  const rows = () =>
    db.select().from(outboundMessages).where(eq(outboundMessages.bulkBatchId, batch.id));
  const failed = (await rows()).filter((m) => m.status === "failed");
  assert.equal(failed.length, 2);
  for (const m of failed) {
    assert.equal(m.attemptCount, 1);
    assert.ok(m.nextRetryAt && m.nextRetryAt > morning);
    assert.match(m.errorMessage ?? "", /private|local/i);
  }

  // Once the settings are fixed, the retry goes out.
  await db.delete(mailboxConnections);
  const retry = await attemptDispatchMessage(failed[0].id, { now: failed[0].nextRetryAt! });
  assert.equal(retry.outcome, "sent");

  await cancelBulkEmailBatch(batch.id, "Postponed", hoa);
  const after = await rows();
  assert.deepEqual(after.map((m) => m.status).sort(), ["cancelled", "cancelled", "sent"]);
  assert.ok(after.every((m) => m.nextRetryAt === null));
});
