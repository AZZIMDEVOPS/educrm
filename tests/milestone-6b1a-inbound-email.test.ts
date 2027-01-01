import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../src/db";
import {
  activities,
  applications,
  auditLogs,
  consents,
  emailOptOuts,
  emailOutbox,
  families,
  grades,
  guardians,
  inAppAlerts,
  inboundEmails,
  intakes,
  lostReasons,
  outboundMessages,
  tasks,
  testInbox,
  users,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import {
  getInboundMailboxProvider,
  setTestInboundMailboxProvider,
  type InboundRawMessage,
} from "../src/server/adapters/inbound-mailbox-adapter";
import { formatPhoneDisplay } from "../src/lib/format";
import { findPossibleMatches } from "../src/server/services/dedup-service";
import { createEnquiry } from "../src/server/services/enquiry-service";
import { changeFamilyOwner, ForbiddenError } from "../src/server/services/family-service";
import {
  attachInboundEmailToFamily,
  dismissInboundEmail,
  extractReferenceHint,
  listEmailsToSort,
  processInboundMailbox,
  promoteInboundEmailToNewEnquiry,
  redactInboundEmailText,
  simulateFakeInboundEmail,
} from "../src/server/services/inbound-email-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import {
  draftOutboundMessage,
  releaseOutboundMessage,
} from "../src/server/services/message-service";
import { getMyDayData } from "../src/server/services/my-day-service";
import { moveApplicationStage } from "../src/server/services/stage-service";

async function getTestActor(email: string): Promise<SessionUser> {
  const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  assert.ok(u, `Missing seeded user ${email}`);
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    totpEnabled: u.totpEnabled,
    twoFactorVerified: true,
    sectionSlugs: ["pre_school", "primary"],
    sessionId: `test-session-${u.id}`,
  };
}

test("Milestone 6b-1a: provider guard, production simulation block, bad-email 3-strike isolation, filtering + 30-day purge, and OOO non-reply", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");
  const frontOffice = await getTestActor("reception@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");

  const origProvider = process.env.INBOUND_MAILBOX_PROVIDER;
  const origAppEnv = process.env.APP_ENV;
  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;

  try {
    // Unimplemented inbound providers (google/microsoft) are refused in EVERY environment
    process.env.INBOUND_MAILBOX_PROVIDER = "google";
    assert.throws(() => getInboundMailboxProvider(), /not enabled/i);
    process.env.INBOUND_MAILBOX_PROVIDER = "microsoft";
    assert.throws(() => getInboundMailboxProvider(), /not enabled/i);
    process.env.INBOUND_MAILBOX_PROVIDER = "fake";
    assert.equal(getInboundMailboxProvider().name, "fake");

    // Item 16: Simulation refused when APP_ENV=production
    process.env.APP_ENV = "production";
    await assert.rejects(
      () =>
        simulateFakeInboundEmail(
          {
            fromEmail: `prod-block-${tag}@example.invalid`,
            subject: "Blocked in prod",
            bodyText: "Should not work",
          },
          admin
        ),
      ForbiddenError
    );
    process.env.APP_ENV = "local";

    // Item 3 & All 6 roles RBAC on Emails to sort & simulation
    for (const forbidden of [faith, frontOffice, marketing, leadership]) {
      await assert.rejects(() => listEmailsToSort("needs_matching", forbidden), ForbiddenError);
      await assert.rejects(
        () =>
          simulateFakeInboundEmail(
            { fromEmail: `rbac-${tag}@example.invalid`, subject: "No", bodyText: "No" },
            forbidden
          ),
        ForbiddenError
      );
    }

    // Ensure no leftover unprocessed rows from interrupted test runs
    await db.delete(testInbox);

    // Item 1: One bad email never blocks the rest; after 3 failed attempts -> 'failed' + alert
    const badId = `bad-email-${tag}`;
    const goodId = `good-email-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: badId,
        fromEmail: `corrupt-${tag}@example.invalid`,
        subject: `Corrupt Email ${tag}`,
        bodyText: "Broken payload",
        headers: { "X-Simulate-Error": "Corrupt MIME structure" },
        runSyncNow: false,
      },
      admin
    );
    await simulateFakeInboundEmail(
      {
        providerMessageId: goodId,
        fromEmail: `new-parent-${tag}@example.invalid`,
        fromName: `Grace Good ${tag}`,
        subject: `Enquiry about Grade 1 ${tag}`,
        bodyText: "Hello, we want to ask about Grade 1.",
        receivedAt: new Date("2027-04-06T09:15:00+03:00"),
        runSyncNow: false,
      },
      admin
    );

    // Run 1: bad fails (attempt 1 -> retrying), good STILL imports cleanly!
    const run1 = await processInboundMailbox();
    assert.equal(run1.failedRetry, 1);
    assert.equal(run1.newEnquiries, 1, "Bad email must NOT block good email right after it");

    // Duplicate delivery check: running sync again does NOT re-import goodId; bad fails attempt 2
    const run2 = await processInboundMailbox();
    assert.equal(run2.failedRetry, 1);
    assert.equal(run2.newEnquiries, 0, "Already imported email must never be imported twice");

    // Run 3: bad fails attempt 3 -> permanently 'failed' ("Could not be read") + alert HoA/Admin
    const run3 = await processInboundMailbox();
    assert.equal(run3.failedPermanent, 1);
    const [badRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, badId));
    assert.equal(badRow.status, "failed");
    assert.equal(badRow.failureCount, 3);

    const failedList = await listEmailsToSort("failed", hoa);
    assert.ok(failedList.some((r) => r.id === badRow.id));

    // Item 6, 9, 11: Verify goodId's new enquiry:
    // - clock starts at provider's receivedAt (2027-04-06T09:15+03:00)
    // - guardian phonePrimary is NULL ("No phone number yet"), NO 'given' row in consents, contactBasis='contacted_by_email'
    const [goodRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, goodId));
    assert.equal(goodRow.status, "new_enquiry");
    assert.ok(goodRow.familyId && goodRow.applicationId);

    const [goodGuard] = await db
      .select()
      .from(guardians)
      .where(eq(guardians.familyId, goodRow.familyId!));
    assert.equal(goodGuard.phonePrimary, null);
    assert.equal(formatPhoneDisplay(goodGuard.phonePrimary), "No phone number yet");
    assert.equal(goodGuard.contactBasis, "contacted_by_email");
    const goodConsents = await db
      .select()
      .from(consents)
      .where(eq(consents.guardianId, goodGuard.id));
    assert.equal(goodConsents.length, 0, "Email enquiry must NOT write 'given' into consents ledger");

    const [goodApp] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, goodRow.applicationId!));
    assert.equal(goodApp.firstChannel, "email");
    assert.equal(goodApp.createdAt.toISOString(), new Date("2027-04-06T09:15:00+03:00").toISOString());

    // Item 11: Two guardians with empty/null phone numbers NEVER match in findPossibleMatches
    const emptyMatches = await findPossibleMatches({
      phone: "",
      viewerRole: "super_admin",
    });
    assert.equal(emptyMatches.length, 0, "Empty phone numbers must NEVER match");

    // Item 2 & 7: OOO reply & no-reply notice go to Filtered (never waiting-for-answer),
    // "Make this an enquiry" promotes no-reply notice, and 30-day purge deletes filtered content
    const oooId = `ooo-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: oooId,
        fromEmail: `new-parent-${tag}@example.invalid`,
        subject: "Automatic reply: Out of Office",
        bodyText: "I am out of office until Monday.",
        headers: { "Auto-Submitted": "auto-replied" },
      },
      admin
    );
    const [oooRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, oooId));
    assert.equal(oooRow.status, "filtered");
    assert.equal(oooRow.filterReason, "out_of_office");
    assert.equal(oooRow.needsReply, false, "OOO reply must NEVER set needsReply");

    const noreplyId = `noreply-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: noreplyId,
        fromEmail: "no-reply@school-website.invalid",
        fromName: "Website Form Notice",
        subject: `Website enquiry notice ${tag}`,
        bodyText: "Parent Mary asked about PP2.",
        receivedAt: new Date("2027-04-06T11:00:00+03:00"),
      },
      admin
    );
    const [nrRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, noreplyId));
    assert.equal(nrRow.status, "filtered");
    assert.equal(nrRow.filterReason, "no_reply_sender");

    // "Make this an enquiry" from Filtered tab (Part 1 #4 requires real parent email or phone; never saves no-reply!)
    const promoted = await promoteInboundEmailToNewEnquiry(nrRow.id, hoa, {
      parentName: `Website Parent ${tag}`,
      phone: `0762${String(Date.now()).slice(-6)}`,
    });
    assert.equal(promoted.status, "new_enquiry");
    assert.ok(promoted.familyId && promoted.applicationId);

    // 30-day purge on filtered emails deletes content, keeps ID/date/reason
    const oldFilteredId = `old-filt-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: oldFilteredId,
        fromEmail: `promo-${tag}@newsletter.invalid`,
        subject: "Old newsletter",
        bodyText: "Buy something",
        headers: { "List-Unsubscribe": "<mailto:unsub@newsletter.invalid>" },
        receivedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      },
      admin
    );
    const [purgedRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, oldFilteredId));
    assert.ok(purgedRow.contentPurgedAt !== null, "Filtered email > 30 days must be purged");
    assert.equal(purgedRow.bodyText, null);
    assert.equal(purgedRow.filterReason, "newsletter_bulk");
  } finally {
    if (origProvider === undefined) delete process.env.INBOUND_MAILBOX_PROVIDER;
    else process.env.INBOUND_MAILBOX_PROVIDER = origProvider;
    if (origAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = origAppEnv;
  }
});

test("Milestone 6b-1a: Message-ID header threading, mismatch -> Needs matching, unknown sender notice, shared email, closed app, stopped sender, redaction, merge/undo, lock & cap", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");
  const brian = await getTestActor("brian.kiptoo@mec-test.local");
  const frontOffice = await getTestActor("reception@mec-test.local");

  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [pp1] = await db.select().from(grades).where(eq(grades.name, "PP1")).limit(1);
  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;

  const emailA = `fama-${tag}@example.invalid`;
  const emailB = `famb-${tag}@example.invalid`;
  const sharedEmail = `shared-${tag}@example.invalid`;
  const stoppedEmail = `stopped-${tag}@example.invalid`;

  // Create Family A (Faith) and Family B (Brian)
  const enqA = await createEnquiry(
    {
      channel: "website",
      phone: `+25478411${tag}`,
      guardianName: `Parent A ${tag}`,
      guardianEmail: emailA,
      childName: `Child A ${tag}`,
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: faith.id }).where(eq(families.id, enqA.familyId));
  await db.update(applications).set({ ownerId: faith.id }).where(eq(applications.id, enqA.applicationId));
  const [gA] = await db.select().from(guardians).where(eq(guardians.familyId, enqA.familyId));

  const enqB = await createEnquiry(
    {
      channel: "website",
      phone: `+25478422${tag}`,
      guardianName: `Parent B ${tag}`,
      guardianEmail: emailB,
      childName: `Child B ${tag}`,
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: brian.id }).where(eq(families.id, enqB.familyId));
  await db.update(applications).set({ ownerId: brian.id }).where(eq(applications.id, enqB.applicationId));

  try {
    // Item 5: Send an outbound email to Family A -> stores our RFC Message-ID in outbound_messages & email_outbox
    const outDraft = await draftOutboundMessage(
      {
        familyId: enqA.familyId,
        guardianId: gA.id,
        applicationId: enqA.applicationId,
        subject: `Hello Parent A ${tag}`,
        body: "When would you like to visit?",
      },
      faith
    );
    const daytime = new Date("2027-04-06T10:00:00+03:00");
    await releaseOutboundMessage(outDraft.id, { expectedContentHash: outDraft.contentHash!, now: daytime }, faith);
    const [outboxRow] = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.outboundMessageId, outDraft.id));
    assert.ok(outboxRow.rfcMessageId?.startsWith("<mec-one-"), "Outbox must store generated RFC Message-ID");

    // Item 4a: Reply with In-Reply-To matching Family A, sent from UNKNOWN email -> threads onto Family A with senderNotOnRecord = true, does NOT add address!
    const unknownReplyId = `unk-reply-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: unknownReplyId,
        fromEmail: `spouse-other-${tag}@example.invalid`,
        fromName: "Spouse Work Email",
        subject: `Re: Hello Parent A ${tag}`,
        bodyText: "Tuesday at 10am works. Note: child has asthma.",
        inReplyTo: outboxRow.rfcMessageId!,
      },
      admin
    );
    const [unkReplyRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, unknownReplyId));
    assert.equal(unkReplyRow.status, "threaded");
    assert.equal(unkReplyRow.familyId, enqA.familyId);
    assert.equal(unkReplyRow.senderNotOnRecord, true);
    const guardsAfter = await db.select().from(guardians).where(eq(guardians.familyId, enqA.familyId));
    assert.ok(
      !guardsAfter.some((g) => g.email === `spouse-other-${tag}@example.invalid`),
      "Unknown reply address must NOT be added to guardians automatically"
    );

    // Item 13: Officer removes sensitive text ("asthma") -> gone from inbound_emails, activities, and NOT in audit_logs!
    await assert.rejects(
      () => redactInboundEmailText(unkReplyRow.id, { redactedBody: "Nope" }, brian),
      ForbiddenError
    );
    await assert.rejects(
      () => redactInboundEmailText(unkReplyRow.id, { redactedBody: "Nope" }, frontOffice),
      ForbiddenError
    );
    await redactInboundEmailText(
      unkReplyRow.id,
      { redactedBody: "Tuesday at 10am works. [Sensitive health text removed]" },
      faith
    );
    const [redactedRow] = await db.select().from(inboundEmails).where(eq(inboundEmails.id, unkReplyRow.id));
    assert.ok(!redactedRow.bodyText?.includes("asthma"));
    assert.ok(redactedRow.redactedNote?.includes(faith.name));
    const [redactedAct] = await db.select().from(activities).where(eq(activities.id, redactedRow.activityId!));
    assert.ok(!redactedAct.body?.includes("asthma"));
    const [redactAudit] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.entityId, unkReplyRow.id), eq(auditLogs.action, "inbound_email.sensitive_text_removed")))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    assert.ok(redactAudit);
    assert.ok(!JSON.stringify(redactAudit).includes("asthma"), "Removed text must NEVER be stored in audit_logs");

    // Item 4b: Reply with In-Reply-To matching Family A, sent from Family B's guardian -> Needs matching!
    const mismatchId = `mismatch-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: mismatchId,
        fromEmail: emailB,
        subject: `Re: ${enqA.reference} question`,
        bodyText: "Mismatch test",
        inReplyTo: outboxRow.rfcMessageId!,
      },
      admin
    );
    const [mismatchRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, mismatchId));
    assert.equal(mismatchRow.status, "needs_matching", "Header/sender family conflict must go to Needs matching");
    assert.equal(mismatchRow.referenceHint, extractReferenceHint(`Re: ${enqA.reference} question`));
    assert.ok(mismatchRow.candidateFamilyIds.includes(enqA.familyId));
    assert.ok(mismatchRow.candidateFamilyIds.includes(enqB.familyId));

    // My day shows Emails to sort count for HoA
    const hoaMyDay = await getMyDayData(hoa);
    assert.ok((hoaMyDay.counts.emailsToSort ?? 0) >= 1);

    // Dismiss mismatch cleanly
    await dismissInboundEmail(mismatchRow.id, "Test cleanup", hoa);

    // Two families sharing one email address -> Needs matching (never guess!)
    const sh1 = await createEnquiry(
      {
        channel: "website",
        phone: `+25478433${tag}`,
        guardianName: `Shared One ${tag}`,
        guardianEmail: sharedEmail,
        childName: `ShChild 1 ${tag}`,
        gradeId: pp1.id,
        intakeId: defaultIntake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    const sh2 = await createEnquiry(
      {
        channel: "website",
        phone: `+25478444${tag}`,
        guardianName: `Shared Two ${tag}`,
        guardianEmail: sharedEmail,
        childName: `ShChild 2 ${tag}`,
        gradeId: pp1.id,
        intakeId: defaultIntake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    const sharedInId = `shared-in-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: sharedInId,
        fromEmail: sharedEmail,
        subject: `Question from shared email ${tag}`,
        bodyText: "Which family am I?",
      },
      admin
    );
    const [sharedRow] = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, sharedInId));
    assert.equal(sharedRow.status, "needs_matching", "Two families sharing one email must go to Needs matching");
    assert.ok(sharedRow.candidateFamilyIds.includes(sh1.familyId));
    assert.ok(sharedRow.candidateFamilyIds.includes(sh2.familyId));

    // Attach to sh1 manually
    const attached = await attachInboundEmailToFamily(sharedRow.id, sh1.familyId, hoa);
    assert.equal(attached.status, "threaded");
    assert.equal(attached.familyId, sh1.familyId);

    // Item 8: Reply about a closed (Lost) application is shown to owner and NEVER reopens the application
    const [lr] = await db.select().from(lostReasons).limit(1);
    await moveApplicationStage({
      applicationId: enqB.applicationId,
      toStage: "lost",
      lostReasonId: lr.id,
      actor: brian,
    });
    const closedReplyId = `closed-reply-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: closedReplyId,
        fromEmail: emailB,
        subject: "Checking back next year",
        bodyText: "We might reconsider next year.",
      },
      admin
    );
    const [appBAfter] = await db.select().from(applications).where(eq(applications.id, enqB.applicationId));
    assert.equal(appBAfter.stage, "lost", "Reply about a Lost application must NEVER reopen it");

    // Item 10: Stopped sender writing to us with no phone -> keeps stop, routes task + alert to HoA
    await db.insert(emailOptOuts).values({ emailNormalised: stoppedEmail, source: "stop_link" }).onConflictDoNothing();
    const stopInId = `stop-in-${tag}`;
    await simulateFakeInboundEmail(
      {
        providerMessageId: stopInId,
        fromEmail: stoppedEmail,
        fromName: `Stopped Parent ${tag}`,
        subject: "I stopped emails but have a question",
        bodyText: "Can you call me?",
      },
      admin
    );
    const [stopInRow] = await db.select().from(inboundEmails).where(eq(inboundEmails.providerMessageId, stopInId));
    assert.equal(stopInRow.status, "new_enquiry");
    const [stopGuard] = await db.select().from(guardians).where(eq(guardians.familyId, stopInRow.familyId!));
    assert.equal(stopGuard.optedOutAll, true, "Stop must remain active when stopped sender emails us");
    const [stopTask] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.familyId, stopInRow.familyId!), eq(tasks.status, "open")));
    assert.equal(stopTask.type, "other");
    assert.ok(stopTask.title.includes("No way to contact this parent"));

    // Item 12: Owner change, merge, and undo merge all include inbound_emails
    await changeFamilyOwner(
      { familyId: enqA.familyId, newOwnerId: brian.id, handoverNote: "Inbound owner sync check" },
      hoa
    );
    const [inAfterOwner] = await db.select().from(inboundEmails).where(eq(inboundEmails.id, unkReplyRow.id));
    assert.equal(inAfterOwner.ownerId, brian.id);

    const mergeRes = await executeFamilyMerge({
      sourceFamilyId: enqA.familyId,
      targetFamilyId: sh1.familyId,
      combineGuardians: [],
      combineChildren: [],
      actor: hoa,
    });
    const [inAfterMerge] = await db.select().from(inboundEmails).where(eq(inboundEmails.id, unkReplyRow.id));
    assert.equal(inAfterMerge.familyId, sh1.familyId, "Merge must move inbound_emails to surviving family");

    await undoFamilyMerge({ mergeId: mergeRes.id, actor: hoa });
    const [inAfterUndo] = await db.select().from(inboundEmails).where(eq(inboundEmails.id, unkReplyRow.id));
    assert.equal(inAfterUndo.familyId, enqA.familyId, "Undo merge must restore inbound_emails to source family");

    // Item 15: Parallel job run (advisory lock on dedicated connection) + per-run enquiry cap + crash half-way recovery
    let fetchCalls = 0;
    const batchItems: InboundRawMessage[] = [
      {
        providerMessageId: `cap-1-${tag}`,
        rfcMessageId: `<cap-1-${tag}@example.invalid>`,
        inReplyTo: null,
        references: [],
        fromEmail: `cap1-${tag}@example.invalid`,
        fromName: "Cap One",
        toEmail: "admissions-test@example.invalid",
        subject: "Cap 1",
        bodyText: "Body 1",
        headers: {},
        receivedAt: new Date(),
      },
      {
        providerMessageId: `cap-2-${tag}`,
        rfcMessageId: `<cap-2-${tag}@example.invalid>`,
        inReplyTo: null,
        references: [],
        fromEmail: `cap2-${tag}@example.invalid`,
        fromName: "Cap Two",
        toEmail: "admissions-test@example.invalid",
        subject: "Cap 2",
        bodyText: "Body 2",
        headers: {},
        receivedAt: new Date(),
      },
    ];
    setTestInboundMailboxProvider({
      name: "fake",
      async fetchNewMessages() {
        fetchCalls++;
        await new Promise((r) => setTimeout(r, 150));
        return { items: batchItems, nextCursor: null };
      },
    });

    const [p1, p2] = await Promise.all([
      processInboundMailbox({ maxNewEnquiriesPerRun: 1 }),
      processInboundMailbox({ maxNewEnquiriesPerRun: 1 }),
    ]);
    setTestInboundMailboxProvider(null);

    const skippedCount = [p1, p2].filter((r) => r.skipped && r.reason === "already_running").length;
    const ranRes = [p1, p2].find((r) => !r.skipped)!;
    assert.equal(skippedCount, 1, "Second concurrent job run must be skipped by dedicated advisory lock");
    assert.equal(fetchCalls, 1, "Provider must only be queried once during concurrent runs");
    assert.equal(ranRes.newEnquiries, 1, "Per-run new enquiry cap must stop at maxNewEnquiriesPerRun");
    assert.equal(ranRes.limitReached, true, "Limit reached flag must be set");

    // Half-way crash recovery: run 1 processes item 1 then item 2 fails; run 2 recovers item 2 without duplicating item 1
    const crashItem1: InboundRawMessage = {
      providerMessageId: `crash-1-${tag}`,
      rfcMessageId: `<crash-1-${tag}@example.invalid>`,
      inReplyTo: null,
      references: [],
      fromEmail: `crash1-${tag}@example.invalid`,
      fromName: "Crash One",
      toEmail: "admissions-test@example.invalid",
      subject: "Crash recovery 1",
      bodyText: "First email before simulated crash",
      headers: {},
      receivedAt: new Date(),
    };
    const crashItem2Bad: InboundRawMessage = {
      providerMessageId: `crash-2-${tag}`,
      rfcMessageId: `<crash-2-${tag}@example.invalid>`,
      inReplyTo: null,
      references: [],
      fromEmail: `crash2-${tag}@example.invalid`,
      fromName: "Crash Two",
      toEmail: "admissions-test@example.invalid",
      subject: "Crash recovery 2",
      bodyText: "Second email after crash",
      headers: { "X-Simulate-Error": "Transient crash mid-batch" },
      receivedAt: new Date(),
    };
    setTestInboundMailboxProvider({
      name: "fake",
      async fetchNewMessages() {
        return { items: [crashItem1, crashItem2Bad], nextCursor: null };
      },
    });
    const crashRun1 = await processInboundMailbox();
    assert.equal(crashRun1.newEnquiries, 1, "Item 1 must succeed before item 2 fails");
    assert.equal(crashRun1.failedRetry, 1, "Item 2 fails cleanly on run 1");

    // On run 2, provider delivers both again (cursor did not advance past crash), item 2 now healthy
    setTestInboundMailboxProvider({
      name: "fake",
      async fetchNewMessages() {
        return {
          items: [crashItem1, { ...crashItem2Bad, headers: {} }],
          nextCursor: null,
        };
      },
    });
    const crashRun2 = await processInboundMailbox();
    setTestInboundMailboxProvider(null);
    assert.equal(crashRun2.newEnquiries, 1, "Run 2 must import only item 2 and never duplicate item 1");
    const crash1Rows = await db
      .select()
      .from(inboundEmails)
      .where(eq(inboundEmails.providerMessageId, crashItem1.providerMessageId));
    assert.equal(crash1Rows.length, 1, "Item 1 must exist exactly once");
  } finally {
    setTestInboundMailboxProvider(null);
    await db.delete(emailOptOuts).where(eq(emailOptOuts.emailNormalised, stoppedEmail));
  }
});
