import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../src/db";
import {
  activities,
  applications,
  children,
  emailAddressBlocks,
  emailOutbox,
  families,
  grades,
  guardians,
  inAppAlerts,
  intakes,
  lostReasons,
  outboundMessages,
  sections,
  sequenceEnrolments,
  sequences,
  tasks,
  templates,
  users,
  visits,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";
import { findPossibleMatches } from "../src/server/services/dedup-service";
import {
  changeFamilyOwner,
  ForbiddenError,
  getFamilyRecord,
  logFamilyActivity,
  NotFoundError,
  recordStopAllRequest,
} from "../src/server/services/family-service";
import {
  buildMergeFieldValues,
  cancelOutboundMessage,
  editOutboundMessage,
  listApprovalQueue,
  releaseOutboundMessage,
} from "../src/server/services/message-service";
import { getMyDayData } from "../src/server/services/my-day-service";
import {
  moveApplicationStage,
  updateChildApplicationDetails,
} from "../src/server/services/stage-service";
import { bookVisit, updateVisitStatus } from "../src/server/services/visit-service";
import {
  processInboundMailbox,
  simulateFakeInboundEmail,
} from "../src/server/services/inbound-email-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import {
  createSequence,
  listSequences,
  previewSequenceStart,
  processDueSequenceDrafts,
  startSequenceForApplication,
  stopAllRunningForSequence,
  stopSequenceEnrolmentById,
  updateSequence,
} from "../src/server/services/sequence-service";

async function getUserByRole(
  role: SessionUser["role"],
  indexOrMatch?: number | string
): Promise<SessionUser> {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      totpEnabled: users.totpEnabled,
    })
    .from(users)
    .where(and(eq(users.role, role), eq(users.status, "active")))
    .orderBy(asc(users.email));
  const found =
    typeof indexOrMatch === "number"
      ? rows[indexOrMatch]
      : typeof indexOrMatch === "string"
        ? rows.find((r) => r.email.toLowerCase().includes(indexOrMatch.toLowerCase()))
        : rows[0];
  if (!found) throw new Error(`No active user found for role ${role}`);
  return {
    ...found,
    sectionSlugs: [],
    sessionId: "test-session",
    twoFactorVerified: true,
  };
}

async function getFirstGradeAndIntake() {
  const [grade] = await db
    .select({ id: grades.id, name: grades.name })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(eq(grades.isActive, true))
    .orderBy(asc(sections.sortOrder), asc(grades.sortOrder))
    .limit(1);
  const [intake] = await db
    .select({ id: intakes.id, name: intakes.name })
    .from(intakes)
    .where(eq(intakes.isActive, true))
    .orderBy(asc(intakes.year), asc(intakes.term))
    .limit(1);
  return { gradeId: grade.id, intakeId: intake.id };
}

async function createTestEnquiry(
  actor: SessionUser,
  opts: {
    suffix: string;
    email?: string | null;
    language?: "en" | "sw";
    marketingAgreed?: boolean;
    phone?: string;
  }
) {
  const { gradeId, intakeId } = await getFirstGradeAndIntake();
  const phone = opts.phone ?? `+25479${String(Math.floor(1000000 + Math.random() * 8999999))}`;
  const res = await createEnquiry(
    {
      channel: "website",
      phone,
      guardianName: `Parent ${opts.suffix}`,
      guardianEmail:
        opts.email === undefined
          ? `seq.${opts.suffix.toLowerCase()}@example.invalid`
          : opts.email ?? undefined,
      estate: "South C",
      childName: `Child ${opts.suffix}`,
      gradeId,
      intakeId,
      admissionsServiceConsent: true,
      marketingConsent: Boolean(opts.marketingAgreed),
      notes: "Test enquiry for follow-up sequences",
    },
    actor
  );
  if (opts.language === "sw") {
    await db
      .update(guardians)
      .set({ preferredLanguage: "sw" })
      .where(eq(guardians.familyId, res.familyId));
  }
  if (actor.role === "admissions_officer") {
    await db
      .update(families)
      .set({ ownerId: actor.id })
      .where(eq(families.id, res.familyId));
    await db
      .update(applications)
      .set({ ownerId: actor.id })
      .where(eq(applications.id, res.applicationId));
  }
  const [guard] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, res.familyId))
    .limit(1);
  return { ...res, guardianId: guard.id, phone };
}

test("Part 1 fixes: PossibleFamilyMatch fields & section-then-grade ordering", async () => {
  const admin = await getUserByRole("super_admin");
  const uniquePhone = `+254788${String(Date.now()).slice(-6)}`;
  const enq = await createTestEnquiry(admin, {
    suffix: `P1_${Date.now()}`,
    phone: uniquePhone,
  });

  const matches = await findPossibleMatches({ phone: uniquePhone, viewerRole: "super_admin" });
  const match = matches.find((m) => m.familyId === enq.familyId);
  assert.ok(match, "Expected possible match for created family");
  assert.ok(match.displayName && match.displayName.length > 0, "displayName populated");
  assert.ok(match.guardianSummary && match.guardianSummary.includes("Parent P1_"), "guardianSummary populated");
  assert.ok(match.childrenSummary && match.childrenSummary.length > 0, "childrenSummary populated");
  assert.ok(typeof match.ownerName === "string", "ownerName populated");

  const orderedGrades = await db
    .select({ name: grades.name, sectionOrder: sections.sortOrder })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(eq(grades.isActive, true))
    .orderBy(asc(sections.sortOrder), asc(grades.sortOrder));
  const idxPlaygroup = orderedGrades.findIndex((g) => g.name.toLowerCase().includes("playgroup"));
  const idxG1 = orderedGrades.findIndex((g) => g.name === "Grade 1");
  const idxG7 = orderedGrades.findIndex((g) => g.name === "Grade 7");
  const idxG10 = orderedGrades.findIndex((g) => g.name === "Grade 10");
  assert.ok(idxPlaygroup >= 0 && idxG1 > idxPlaygroup, "Playgroup comes before Grade 1");
  assert.ok(idxG7 > idxG1 && idxG10 > idxG7, "Grade 1 < Grade 7 < Grade 10");
});

test("Rule 17: Starter sequence seeded OFF, awaiting school approval, 3 steps (days 2, 5, 10)", async () => {
  const admin = await getUserByRole("super_admin");
  const { sequences: all } = await listSequences(admin);
  const starter = all.find((s) => s.slug === "new_enquiry_follow_up");
  assert.ok(starter, "Starter sequence new_enquiry_follow_up must exist");
  assert.equal(starter.name, "New enquiry follow-up");
  assert.equal(starter.category, "service");
  assert.equal(starter.isActive, false, "Starter sequence must start switched OFF");
  assert.equal(starter.approvalStatus, "awaiting_approval");
  assert.equal(starter.stepsJson.length, 3);
  assert.deepEqual(
    starter.stepsJson.map((s) => s.delayWorkingDays),
    [2, 3, 5],
    "Delays 2, 3, 5 = working days 2, 5, 10"
  );

  // Switch it ON for subsequent tests
  await updateSequence(starter.id, { isActive: true }, admin);
});

test("Rules 1, 2, 3: Preview, eligibility refusals, 1 active per child, version snapshot & stop all", async () => {
  const admin = await getUserByRole("super_admin");
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);

  // 1. Happy-path preview in Kiswahili & start
  const swEnq = await createTestEnquiry(admin, {
    suffix: `SW_${Date.now()}`,
    language: "sw",
  });
  const previewSw = await previewSequenceStart(
    {
      familyId: swEnq.familyId,
      applicationId: swEnq.applicationId,
      sequenceId: starter.id,
      guardianId: swEnq.guardianId,
    },
    admin
  );
  assert.equal(previewSw.eligible, true);
  assert.equal(previewSw.language, "sw");
  assert.equal(previewSw.steps.length, 3);
  assert.ok(previewSw.steps[0].subject && previewSw.steps[0].body, "Step 1 Kiswahili wording rendered");
  assert.ok(previewSw.steps[0].expectedDate.length > 0, "Expected date shown");

  const started = await startSequenceForApplication(
    {
      familyId: swEnq.familyId,
      applicationId: swEnq.applicationId,
      sequenceId: starter.id,
      guardianId: swEnq.guardianId,
    },
    admin
  );
  assert.equal(started.status, "active");
  assert.equal(started.sequenceVersion, starter.version);

  // Second active sequence on same child refused (Rule 1)
  await assert.rejects(
    () =>
      startSequenceForApplication(
        {
          familyId: swEnq.familyId,
          applicationId: swEnq.applicationId,
          sequenceId: starter.id,
          guardianId: swEnq.guardianId,
        },
        admin
      ),
    /already has an active/i
  );

  // Rule 3: Editing sequence bumps version; running enrolment keeps original snapshot
  const updatedSeq = await updateSequence(
    starter.id,
    {
      steps: [
        { stepOrder: 1, templateSlug: "seq_new_enquiry_1", delayWorkingDays: 1 },
        { stepOrder: 2, templateSlug: "seq_new_enquiry_2", delayWorkingDays: 2 },
      ],
    },
    admin
  );
  assert.equal(updatedSeq.version, starter.version + 1);
  const [enrolAfterEdit] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, started.id))
    .limit(1);
  assert.equal(enrolAfterEdit.sequenceVersion, starter.version);
  assert.equal((enrolAfterEdit.stepsSnapshotJson ?? []).length, 3, "Running sequence kept 3 original steps");

  // Restore starter steps back to 3 steps (2, 3, 5)
  await updateSequence(
    starter.id,
    {
      steps: [
        { stepOrder: 1, templateSlug: "seq_new_enquiry_1", delayWorkingDays: 2 },
        { stepOrder: 2, templateSlug: "seq_new_enquiry_2", delayWorkingDays: 3 },
        { stepOrder: 3, templateSlug: "seq_new_enquiry_3", delayWorkingDays: 5 },
      ],
    },
    admin
  );

  // Rule 2 refusals:
  // a) No email
  const noEmailEnq = await createTestEnquiry(admin, {
    suffix: `NOEMAIL_${Date.now()}`,
    email: null,
  });
  const prevNoEmail = await previewSequenceStart(
    {
      familyId: noEmailEnq.familyId,
      applicationId: noEmailEnq.applicationId,
      sequenceId: starter.id,
      guardianId: noEmailEnq.guardianId,
    },
    admin
  );
  assert.equal(prevNoEmail.eligible, false);
  assert.match(prevNoEmail.ineligibleReason ?? "", /no email/i);

  // b) Bounced email
  const bouncedAddr = `bounced.${Date.now()}@example.invalid`;
  const bounceEnq = await createTestEnquiry(admin, {
    suffix: `BOUNCE_${Date.now()}`,
    email: bouncedAddr,
  });
  await db.insert(emailAddressBlocks).values({
    emailNormalised: bouncedAddr,
    reason: "550 User unknown",
    smtpCode: "550",
    blockedAt: new Date(),
  });
  const prevBounce = await previewSequenceStart(
    {
      familyId: bounceEnq.familyId,
      applicationId: bounceEnq.applicationId,
      sequenceId: starter.id,
      guardianId: bounceEnq.guardianId,
    },
    admin
  );
  assert.equal(prevBounce.eligible, false);
  assert.match(prevBounce.ineligibleReason ?? "", /bounce/i);

  // c) Marketing sequence without marketing consent (Fix 6: marketing sequence uses marketing template)
  const mktTplSlug = `seq_mkt_news_${Date.now()}`;
  await db.insert(templates).values({
    slug: mktTplSlug,
    name: "Open Day News",
    language: "en",
    category: "marketing",
    version: 1,
    subject: "Open Day news for {{child_name}}",
    body: "Hello {{guardian_name}}, join us at Moi Educational Centre.",
    approvalStatus: "awaiting_approval",
    isActive: true,
  });
  const mktSeq = await createSequence(
    {
      name: `Open Day News ${Date.now()}`,
      category: "marketing",
      validStages: ["new", "contacted"],
      steps: [{ stepOrder: 1, templateSlug: mktTplSlug, delayWorkingDays: 2 }],
      isActive: true,
    },
    admin
  );
  const noMktEnq = await createTestEnquiry(admin, {
    suffix: `NOMKT_${Date.now()}`,
    marketingAgreed: false,
  });
  const prevNoMkt = await previewSequenceStart(
    {
      familyId: noMktEnq.familyId,
      applicationId: noMktEnq.applicationId,
      sequenceId: mktSeq.id,
      guardianId: noMktEnq.guardianId,
    },
    admin
  );
  assert.equal(prevNoMkt.eligible, false);
  assert.match(prevNoMkt.ineligibleReason ?? "", /marketing/i);

  // d) Switching off blocks new starts only; running stays active until stop_all
  await updateSequence(starter.id, { isActive: false }, admin);
  const afterOffEnq = await createTestEnquiry(admin, { suffix: `OFF_${Date.now()}` });
  await assert.rejects(
    () =>
      startSequenceForApplication(
        {
          familyId: afterOffEnq.familyId,
          applicationId: afterOffEnq.applicationId,
          sequenceId: starter.id,
          guardianId: afterOffEnq.guardianId,
        },
        admin
      ),
    /switched off/i
  );
  const [stillRunning] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, started.id))
    .limit(1);
  assert.equal(stillRunning.status, "active", "Switching off does not stop running sequences");

  const stopAllRes = await stopAllRunningForSequence(starter.id, "Admin stopped all", admin);
  assert.ok(stopAllRes.stoppedCount >= 1);
  const [nowStopped] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, started.id))
    .limit(1);
  assert.equal(nowStopped.status, "stopped");

  // Re-enable starter for next tests
  await updateSequence(starter.id, { isActive: true }, admin);
});

test("Rules 4, 5, 8, 9, 20: Concurrent jobs create 1 draft, send advances step without stopping clock, skip vs stop", async () => {
  const admin = await getUserByRole("super_admin");
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);

  const enq = await createTestEnquiry(admin, { suffix: `RACE_${Date.now()}` });
  const enrol = await startSequenceForApplication(
    {
      familyId: enq.familyId,
      applicationId: enq.applicationId,
      sequenceId: starter.id,
      guardianId: enq.guardianId,
    },
    admin
  );

  // Make step 1 due 10 days ago (simulate downtime)
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000) })
    .where(eq(sequenceEnrolments.id, enrol.id));

  // Run TWO jobs in parallel (Rule 20)
  await Promise.all([
    processDueSequenceDrafts(new Date()),
    processDueSequenceDrafts(new Date()),
  ]);

  const drafts = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol.id));
  assert.equal(drafts.length, 1, "Concurrent jobs & downtime must create ONLY ONE draft");
  assert.equal(drafts[0].status, "queued");
  assert.equal(drafts[0].sequenceStepOrder, 1);
  assert.equal(drafts[0].sequenceTotalSteps, 3);
  assert.equal(drafts[0].countsAsHumanReply, false);

  // Running job again while step 1 is still waiting creates NO step 2 draft (Rule 5)
  await processDueSequenceDrafts(new Date());
  const draftsAfterSecond = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol.id));
  assert.equal(draftsAfterSecond.length, 1, "No step 2 while step 1 is still waiting");

  // Check approval queue includes sequence badge fields (Rule 16)
  const queue = await listApprovalQueue(admin, { familyId: enq.familyId });
  const qItem = queue.find((q) => q.id === drafts[0].id);
  assert.ok(qItem);
  assert.equal(qItem.sequenceStepOrder, 1);
  assert.equal(qItem.sequenceTotalSteps, 3);

  // Release & send step 1
  const relRes = await releaseOutboundMessage(
    drafts[0].id,
    {
      expectedContentHash: drafts[0].contentHash ?? "",
      overrideQuietHours: true,
      overrideReason: "Test immediate release",
    },
    admin
  );
  assert.equal(relRes.status, "sent");

  // Rule 8: Response clock NOT stopped & reply task still open
  const [appAfterSend] = await db
    .select({ firstRespondedAt: applications.firstRespondedAt })
    .from(applications)
    .where(eq(applications.id, enq.applicationId))
    .limit(1);
  assert.equal(appAfterSend.firstRespondedAt, null, "Sequence email must NEVER stop response clock");

  const openTasks = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, enq.applicationId), eq(tasks.status, "open")));
  assert.ok(openTasks.length >= 1, "Sequence email must NEVER complete officer tasks");

  // Enrolment advanced to currentStep = 2 with nextStepAt in the future
  const [enrolAfterStep1] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrol.id))
    .limit(1);
  assert.equal(enrolAfterStep1.currentStep, 2);
  assert.ok(enrolAfterStep1.nextStepAt && enrolAfterStep1.nextStepAt > new Date());

  // Make step 2 due and draft it
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol.id));
  await processDueSequenceDrafts(new Date());

  const step2Drafts = await db
    .select()
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.sequenceEnrolmentId, enrol.id),
        eq(outboundMessages.sequenceStepOrder, 2)
      )
    );
  assert.equal(step2Drafts.length, 1);

  // Rule 9: Cancel with "skip" keeps sequence active and schedules step 3
  await cancelOutboundMessage(step2Drafts[0].id, "Skip step 2", admin, "skip");
  const [enrolAfterSkip] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrol.id))
    .limit(1);
  assert.equal(enrolAfterSkip.status, "active", "Skip keeps sequence active");
  assert.equal(enrolAfterSkip.currentStep, 3);
  assert.ok(enrolAfterSkip.nextStepAt && enrolAfterSkip.nextStepAt > new Date());

  // Make step 3 due, draft it, and cancel with "stop"
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol.id));
  await processDueSequenceDrafts(new Date());
  const [step3Draft] = await db
    .select()
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.sequenceEnrolmentId, enrol.id),
        eq(outboundMessages.sequenceStepOrder, 3)
      )
    )
    .limit(1);
  assert.ok(step3Draft);

  await cancelOutboundMessage(step3Draft.id, "Stop sequence", admin, "stop");
  const [enrolAfterStop] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrol.id))
    .limit(1);
  assert.equal(enrolAfterStop.status, "stopped", "Cancel with stop ends sequence");
});

test("Rule 7 & Fix 6: Missing language refused on start; if removed later warns ONCE and resumes when restored", async () => {
  const admin = await getUserByRole("super_admin");
  const slug = `seq_lang_test_${Date.now()}`;
  await db.insert(templates).values({
    slug,
    name: "EN Only Step",
    language: "en",
    category: "service",
    version: 1,
    subject: "Checking in {{child_name}}",
    body: "Hello {{guardian_name}}",
    approvalStatus: "awaiting_approval",
    isActive: true,
  });

  const seq = await createSequence(
    {
      name: `Lang Test Seq ${Date.now()}`,
      category: "service",
      validStages: ["new", "contacted"],
      steps: [{ stepOrder: 1, templateSlug: slug, delayWorkingDays: 1 }],
      isActive: true,
    },
    admin
  );

  const swEnq = await createTestEnquiry(admin, {
    suffix: `MISS_SW_${Date.now()}`,
    language: "sw",
  });

  // Fix 6: Starting refused when sw template is missing, naming Step 1
  const prevMissing = await previewSequenceStart(
    {
      familyId: swEnq.familyId,
      applicationId: swEnq.applicationId,
      sequenceId: seq.id,
      guardianId: swEnq.guardianId,
    },
    admin
  );
  assert.equal(prevMissing.eligible, false);
  assert.match(prevMissing.ineligibleReason ?? "", /Step 1/i);
  await assert.rejects(
    () =>
      startSequenceForApplication(
        {
          familyId: swEnq.familyId,
          applicationId: swEnq.applicationId,
          sequenceId: seq.id,
          guardianId: swEnq.guardianId,
        },
        admin
      ),
    /Step 1/i
  );

  // Add sw template so start succeeds, then remove it later -> warns ONCE, then resumes when restored!
  const [swTpl] = await db
    .insert(templates)
    .values({
      slug,
      name: "SW Step",
      language: "sw",
      category: "service",
      version: 1,
      subject: "Habari {{child_name}}",
      body: "Mpendwa {{guardian_name}}",
      approvalStatus: "awaiting_approval",
      isActive: true,
    })
    .returning();

  const enrol = await startSequenceForApplication(
    {
      familyId: swEnq.familyId,
      applicationId: swEnq.applicationId,
      sequenceId: seq.id,
      guardianId: swEnq.guardianId,
    },
    admin
  );

  // Deactivate sw template AFTER start
  await db.update(templates).set({ isActive: false }).where(eq(templates.id, swTpl.id));
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol.id));

  // Run job twice -> 0 drafts, warned ONCE
  await processDueSequenceDrafts(new Date());
  await processDueSequenceDrafts(new Date());

  const draftsWhileMissing = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol.id));
  assert.equal(draftsWhileMissing.length, 0, "Must NOT silently fall back to English");

  const warnings = await db
    .select()
    .from(inAppAlerts)
    .where(
      and(
        eq(inAppAlerts.familyId, swEnq.familyId),
        eq(inAppAlerts.kind, "sequence_missing_template")
      )
    );
  assert.equal(warnings.length, 1, "Owner must be warned ONCE");

  // Restore sw template -> next job run resumes automatically and creates the draft!
  await db.update(templates).set({ isActive: true }).where(eq(templates.id, swTpl.id));
  await processDueSequenceDrafts(new Date());
  const draftsAfterRestore = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol.id));
  assert.equal(draftsAfterRestore.length, 1, "Sequence resumes automatically when template is restored");
  assert.equal(draftsAfterRestore[0].language, "sw");
});

test("Rules 10, 11, 12, 13, 14: Owner change, stops vs non-stops, and reply-during-release race", async () => {
  const admin = await getUserByRole("super_admin");
  const officer1 = await getUserByRole("admissions_officer", 0);
  const officer2 = await getUserByRole("admissions_officer", 1);
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);

  // Rule 10: Owner change moves active sequence & waiting draft
  const ownerEnq = await createTestEnquiry(officer1, { suffix: `OWN_${Date.now()}` });
  const ownerEnrol = await startSequenceForApplication(
    {
      familyId: ownerEnq.familyId,
      applicationId: ownerEnq.applicationId,
      sequenceId: starter.id,
      guardianId: ownerEnq.guardianId,
    },
    officer1
  );
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, ownerEnrol.id));
  await processDueSequenceDrafts(new Date());

  await changeFamilyOwner(
    { familyId: ownerEnq.familyId, newOwnerId: officer2.id, handoverNote: "Handover test" },
    admin
  );
  const [movedEnrol] = await db
    .select({ ownerId: sequenceEnrolments.ownerId })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, ownerEnrol.id))
    .limit(1);
  assert.equal(movedEnrol.ownerId, officer2.id);
  const [movedDraft] = await db
    .select({ id: outboundMessages.id, ownerId: outboundMessages.ownerId })
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, ownerEnrol.id))
    .limit(1);
  assert.equal(movedDraft.ownerId, officer2.id);

  // Rule 13: No-answer call does NOT stop sequence; Rule 11: Answered call DOES stop sequence
  await logFamilyActivity(
    {
      familyId: ownerEnq.familyId,
      applicationId: ownerEnq.applicationId,
      type: "call",
      outcome: "no_answer",
      summary: "No answer",
    },
    officer2
  );
  const [stillActiveAfterNoAns] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, ownerEnrol.id))
    .limit(1);
  assert.equal(stillActiveAfterNoAns.status, "active", "No-answer call must not stop sequence");

  await logFamilyActivity(
    {
      familyId: ownerEnq.familyId,
      applicationId: ownerEnq.applicationId,
      type: "call",
      outcome: "answered",
      summary: "Spoke to parent",
    },
    officer2
  );
  const [stoppedAfterAns] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, ownerEnrol.id))
    .limit(1);
  assert.equal(stoppedAfterAns.status, "stopped", "Answered call must stop sequence");
  const [cancelledDraftAfterAns] = await db
    .select({ status: outboundMessages.status })
    .from(outboundMessages)
    .where(eq(outboundMessages.id, movedDraft.id))
    .limit(1);
  assert.equal(cancelledDraftAfterAns.status, "cancelled", "Waiting draft cancelled on stop");

  // Rule 11 & 14: Reply arriving during release stops sequence & prevents draft from sending
  const replyEmail = `reply.race.${Date.now()}@example.invalid`;
  const replyEnq = await createTestEnquiry(admin, {
    suffix: `RPLY_${Date.now()}`,
    email: replyEmail,
  });
  const replyEnrol = await startSequenceForApplication(
    {
      familyId: replyEnq.familyId,
      applicationId: replyEnq.applicationId,
      sequenceId: starter.id,
      guardianId: replyEnq.guardianId,
    },
    admin
  );
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, replyEnrol.id));
  await processDueSequenceDrafts(new Date());
  const [replyDraft] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, replyEnrol.id))
    .limit(1);
  assert.ok(replyDraft);

  // Parent replies by email BEFORE release completes
  await simulateFakeInboundEmail(
    {
      fromEmail: replyEmail,
      fromName: "Parent Reply",
      subject: "Thanks, we would like to visit",
      bodyText: "Hello, we are ready to book a campus tour next week.",
    },
    admin
  );
  await processInboundMailbox();

  // Attempt to release the already-loaded draft -> must be refused (Rule 14)
  await assert.rejects(
    () =>
      releaseOutboundMessage(
        replyDraft.id,
        {
          expectedContentHash: replyDraft.contentHash ?? "",
          overrideQuietHours: true,
          overrideReason: "Race test",
        },
        admin
      ),
    /already|stopped|cancelled/i
  );

  // Confirm draft was NOT sent to outbox
  const sentOutbox = await db
    .select()
    .from(emailOutbox)
    .where(eq(emailOutbox.outboundMessageId, replyDraft.id));
  assert.equal(sentOutbox.length, 0, "Reply wins: draft must NOT be sent");

  // Rule 11: Attended visit stops sequence
  const visitEnq = await createTestEnquiry(admin, { suffix: `VIS_${Date.now()}` });
  const visitEnrol = await startSequenceForApplication(
    {
      familyId: visitEnq.familyId,
      applicationId: visitEnq.applicationId,
      sequenceId: starter.id,
      guardianId: visitEnq.guardianId,
    },
    admin
  );
  const pastStart = new Date(Date.now() - 60 * 60 * 1000);
  const futureStart = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const futureEnd = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const booked = await bookVisit({
    familyId: visitEnq.familyId,
    applicationId: visitEnq.applicationId,
    type: "tour",
    startsAt: futureStart,
    endsAt: futureEnd,
    notes: "Test visit",
    actor: admin,
  });
  await db.update(visits).set({ startsAt: pastStart }).where(eq(visits.id, booked.id));
  await updateVisitStatus({ visitId: booked.id, status: "attended", actor: admin });
  const [stoppedAfterVisit] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, visitEnrol.id))
    .limit(1);
  assert.equal(stoppedAfterVisit.status, "stopped", "Attended visit stops sequence");

  // Rule 12: Moving to a stage outside validStages (e.g. lost) stops sequence
  const stageEnq = await createTestEnquiry(admin, { suffix: `STG_${Date.now()}` });
  const stageEnrol = await startSequenceForApplication(
    {
      familyId: stageEnq.familyId,
      applicationId: stageEnq.applicationId,
      sequenceId: starter.id,
      guardianId: stageEnq.guardianId,
    },
    admin
  );
  await moveApplicationStage({
    applicationId: stageEnq.applicationId,
    toStage: "contacted",
    actor: admin,
    callOutcome: "no_answer",
  });
  const [stillInValidStage] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, stageEnrol.id))
    .limit(1);
  assert.equal(stillInValidStage.status, "active", "Contacted is still in validStages");

  const [firstLostReason] = await db
    .select({ id: lostReasons.id })
    .from(lostReasons)
    .limit(1);
  await moveApplicationStage({
    applicationId: stageEnq.applicationId,
    toStage: "lost",
    lostReasonId: firstLostReason.id,
    actor: admin,
  });
  const [stoppedOutStage] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, stageEnrol.id))
    .limit(1);
  assert.equal(stoppedOutStage.status, "stopped", "Lost is outside validStages -> stopped");

  // Rule 11: Staff stop-all stops sequence
  const stopEnq = await createTestEnquiry(admin, { suffix: `STOP_${Date.now()}` });
  const stopEnrol = await startSequenceForApplication(
    {
      familyId: stopEnq.familyId,
      applicationId: stopEnq.applicationId,
      sequenceId: starter.id,
      guardianId: stopEnq.guardianId,
    },
    admin
  );
  await recordStopAllRequest(
    { familyId: stopEnq.familyId, guardianId: stopEnq.guardianId, note: "Parent asked to stop" },
    admin
  );
  const [stoppedByStaff] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, stopEnrol.id))
    .limit(1);
  assert.equal(stoppedByStaff.status, "stopped");
});

test("Rule 15: Merge stops sequence on closed_duplicate and undo NEVER restarts stopped sequence", async () => {
  const admin = await getUserByRole("super_admin");
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);

  const src = await createTestEnquiry(admin, { suffix: `MRG_SRC_${Date.now()}` });
  const tgt = await createTestEnquiry(admin, { suffix: `MRG_TGT_${Date.now()}` });

  const srcEnrol = await startSequenceForApplication(
    {
      familyId: src.familyId,
      applicationId: src.applicationId,
      sequenceId: starter.id,
      guardianId: src.guardianId,
    },
    admin
  );
  const tgtEnrol = await startSequenceForApplication(
    {
      familyId: tgt.familyId,
      applicationId: tgt.applicationId,
      sequenceId: starter.id,
      guardianId: tgt.guardianId,
    },
    admin
  );

  const [srcApp] = await db
    .select({ childId: applications.childId, intakeId: applications.intakeId })
    .from(applications)
    .where(eq(applications.id, src.applicationId))
    .limit(1);
  const [tgtApp] = await db
    .select({ childId: applications.childId, intakeId: applications.intakeId })
    .from(applications)
    .where(eq(applications.id, tgt.applicationId))
    .limit(1);

  const mergeRow = await executeFamilyMerge({
    sourceFamilyId: src.familyId,
    targetFamilyId: tgt.familyId,
    combineChildren: [
      {
        sourceChildId: srcApp.childId,
        targetChildId: tgtApp.childId,
        keepApplicationByIntake: {
          [srcApp.intakeId!]: tgt.applicationId,
        },
      },
    ],
    actor: admin,
  });

  // srcEnrol (on closed_duplicate) must be stopped; tgtEnrol stays active
  const [srcEnrolAfterMerge] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, srcEnrol.id))
    .limit(1);
  const [tgtEnrolAfterMerge] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, tgtEnrol.id))
    .limit(1);
  assert.equal(srcEnrolAfterMerge.status, "stopped");
  assert.equal(tgtEnrolAfterMerge.status, "active");

  // Undo merge -> srcEnrol MUST remain stopped (never restarted)
  await undoFamilyMerge({ mergeId: mergeRow.id, actor: admin });
  const [srcEnrolAfterUndo] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, srcEnrol.id))
    .limit(1);
  assert.equal(srcEnrolAfterUndo.status, "stopped", "Undo merge must NEVER restart stopped sequences");

  // Clean up tgtEnrol
  await stopSequenceEnrolmentById(tgtEnrol.id, "Test cleanup", admin);
});

test("Rule 18 (RBAC): Officers own families only; Front Office, Marketing, Leadership refused", async () => {
  const admin = await getUserByRole("super_admin");
  const officer1 = await getUserByRole("admissions_officer", 0);
  const officer2 = await getUserByRole("admissions_officer", 1);
  const frontOffice = await getUserByRole("front_office");
  const marketing = await getUserByRole("marketing");
  const leadership = await getUserByRole("leadership");

  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);

  const enq = await createTestEnquiry(officer1, { suffix: `RBAC_${Date.now()}` });

  // Non-admissions roles refused from listing, creating, previewing, starting
  for (const denied of [frontOffice, marketing, leadership]) {
    await assert.rejects(() => listSequences(denied), ForbiddenError);
    await assert.rejects(
      () =>
        previewSequenceStart(
          {
            familyId: enq.familyId,
            applicationId: enq.applicationId,
            sequenceId: starter.id,
            guardianId: enq.guardianId,
          },
          denied
        ),
      ForbiddenError
    );
    await assert.rejects(
      () =>
        startSequenceForApplication(
          {
            familyId: enq.familyId,
            applicationId: enq.applicationId,
            sequenceId: starter.id,
            guardianId: enq.guardianId,
          },
          denied
        ),
      ForbiddenError
    );
  }

  // Officer2 cannot preview/start on officer1's family
  await assert.rejects(
    () =>
      previewSequenceStart(
        {
          familyId: enq.familyId,
          applicationId: enq.applicationId,
          sequenceId: starter.id,
          guardianId: enq.guardianId,
        },
        officer2
      ),
    ForbiddenError
  );
  await assert.rejects(
    () =>
      startSequenceForApplication(
        {
          familyId: enq.familyId,
          applicationId: enq.applicationId,
          sequenceId: starter.id,
          guardianId: enq.guardianId,
        },
        officer2
      ),
    ForbiddenError
  );

  // Officer cannot create or edit sequences
  await assert.rejects(
    () =>
      createSequence(
        {
          name: "Denied",
          category: "service",
          validStages: ["new"],
          steps: [{ stepOrder: 1, templateSlug: "seq_new_enquiry_1", delayWorkingDays: 2 }],
        },
        officer1
      ),
    ForbiddenError
  );

  // Officer1 CAN start & stop on their own family
  const ownEnrol = await startSequenceForApplication(
    {
      familyId: enq.familyId,
      applicationId: enq.applicationId,
      sequenceId: starter.id,
      guardianId: enq.guardianId,
    },
    officer1
  );
  assert.equal(ownEnrol.status, "active");

  // Family record exposes activeSequence to officer1
  const rec = await getFamilyRecord(enq.familyId, officer1);
  assert.ok(rec.children[0].activeSequence, "activeSequence exposed on Family record");
  assert.equal(rec.children[0].activeSequence?.sequenceName, "New enquiry follow-up");

  // Officer2 cannot stop officer1's sequence
  await assert.rejects(
    () => stopSequenceEnrolmentById(ownEnrol.id, "Unauthorized stop", officer2),
    ForbiddenError
  );

  // Officer1 stops it
  await stopSequenceEnrolmentById(ownEnrol.id, "Done", officer1);
});

test("Review fixes 1–8: scoped stop, owner-change signature refresh/note, merge history survives undo, template validation & labels, My day second guardian Reply+Call, reply-during-release wording", async () => {
  const admin = await getUserByRole("super_admin");
  const officer1 = await getUserByRole("admissions_officer", 0);
  const officer2 = await getUserByRole("admissions_officer", 1);
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);

  // --- Fix 1: Scoped stop checks family ownership (403) and family/child match (404) ---
  const fam1 = await createTestEnquiry(officer1, { suffix: `FIX1A_${Date.now()}` });
  const fam2 = await createTestEnquiry(officer2, { suffix: `FIX1B_${Date.now()}` });
  const enrol1 = await startSequenceForApplication(
    {
      familyId: fam1.familyId,
      applicationId: fam1.applicationId,
      sequenceId: starter.id,
      guardianId: fam1.guardianId,
    },
    officer1
  );
  const enrol2 = await startSequenceForApplication(
    {
      familyId: fam2.familyId,
      applicationId: fam2.applicationId,
      sequenceId: starter.id,
      guardianId: fam2.guardianId,
    },
    officer2
  );

  // Officer1 sending stop to officer2's family using officer1's OWN enrolment ID -> 403 Forbidden
  await assert.rejects(
    () =>
      stopSequenceEnrolmentById(enrol1.id, "Cross-family attempt", officer1, {
        familyId: fam2.familyId,
      }),
    ForbiddenError
  );
  // Officer1 cannot stop officer2's active sequence on officer2's family -> 403 Forbidden
  await assert.rejects(
    () =>
      stopSequenceEnrolmentById(enrol2.id, "Unauthorized", officer1, {
        familyId: fam2.familyId,
        applicationId: fam2.applicationId,
      }),
    ForbiddenError
  );
  const [enrol2StillActive] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, enrol2.id))
    .limit(1);
  assert.equal(enrol2StillActive.status, "active", "Officer2's sequence must remain active");

  // Officer1 sending mismatched applicationId on their OWN family -> 404 NotFound
  await assert.rejects(
    () =>
      stopSequenceEnrolmentById(enrol1.id, "Wrong child", officer1, {
        familyId: fam1.familyId,
        applicationId: fam2.applicationId,
      }),
    NotFoundError
  );
  // Admin sending mismatched familyId for enrol1 -> 404 NotFound
  await assert.rejects(
    () =>
      stopSequenceEnrolmentById(enrol1.id, "Wrong family", admin, {
        familyId: fam2.familyId,
      }),
    NotFoundError
  );

  // --- Fix 2: Owner change rebuilds unedited draft with new owner's name, flags edited draft ---
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol1.id));
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol2.id));
  await processDueSequenceDrafts(new Date());

  const [uneditedDraft] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol1.id))
    .limit(1);
  assert.ok(uneditedDraft);
  assert.ok(uneditedDraft.body.includes(officer1.name), "Initial unedited draft signed by officer1");

  const [editedDraftBefore] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol2.id))
    .limit(1);
  assert.ok(editedDraftBefore);
  await editOutboundMessage(
    editedDraftBefore.id,
    {
      subject: editedDraftBefore.subject,
      body: `Custom edited wording\nRegards, ${officer2.name}`,
    },
    officer2
  );

  // Reassign fam1 (unedited) from officer1 -> officer2
  await changeFamilyOwner(
    { familyId: fam1.familyId, newOwnerId: officer2.id, handoverNote: "Fix 2 unedited test" },
    admin
  );
  const [rebuiltDraft] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, uneditedDraft.id))
    .limit(1);
  assert.ok(rebuiltDraft.body.includes(officer2.name), "Unedited draft rebuilt with new owner's name");
  assert.ok(!rebuiltDraft.body.includes(officer1.name), "Old owner's name removed from unedited draft");
  assert.equal(rebuiltDraft.errorMessage, null);

  // Reassign fam2 (edited) from officer2 -> officer1
  await changeFamilyOwner(
    { familyId: fam2.familyId, newOwnerId: officer1.id, handoverNote: "Fix 2 edited test" },
    admin
  );
  const [flaggedDraft] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, editedDraftBefore.id))
    .limit(1);
  assert.ok(flaggedDraft.body.includes("Custom edited wording"), "Edited draft text preserved");
  assert.equal(flaggedDraft.errorMessage, "Check the signature: the owner has changed.");

  // --- Fix 3: Merge writes "Stopped follow-up sequence: <name>" with "Families were merged" and keeps it after undo ---
  const mSrc = await createTestEnquiry(admin, { suffix: `FIX3S_${Date.now()}` });
  const mTgt = await createTestEnquiry(admin, { suffix: `FIX3T_${Date.now()}` });
  await startSequenceForApplication(
    {
      familyId: mSrc.familyId,
      applicationId: mSrc.applicationId,
      sequenceId: starter.id,
      guardianId: mSrc.guardianId,
    },
    admin
  );
  const [mSrcApp] = await db
    .select({ childId: applications.childId, intakeId: applications.intakeId })
    .from(applications)
    .where(eq(applications.id, mSrc.applicationId))
    .limit(1);
  const [mTgtApp] = await db
    .select({ childId: applications.childId, intakeId: applications.intakeId })
    .from(applications)
    .where(eq(applications.id, mTgt.applicationId))
    .limit(1);

  const mergeRow = await executeFamilyMerge({
    sourceFamilyId: mSrc.familyId,
    targetFamilyId: mTgt.familyId,
    combineChildren: [
      {
        sourceChildId: mSrcApp.childId,
        targetChildId: mTgtApp.childId,
        keepApplicationByIntake: { [mSrcApp.intakeId!]: mTgt.applicationId },
      },
    ],
    actor: admin,
  });

  const mergeStopActs = await db
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.familyId, mTgt.familyId),
        eq(activities.summary, "Stopped follow-up sequence: New enquiry follow-up")
      )
    );
  assert.equal(mergeStopActs.length, 1, "Merge must log stopped sequence in family history");
  assert.match(mergeStopActs[0].body ?? "", /Families were merged/i);

  await undoFamilyMerge({ mergeId: mergeRow.id, actor: admin });
  const afterUndoActs = await db
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.familyId, mSrc.familyId),
        eq(activities.summary, "Stopped follow-up sequence: New enquiry follow-up")
      )
    );
  assert.equal(afterUndoActs.length, 1, "Stopped sequence history entry must remain after undo");
  assert.match(afterUndoActs[0].body ?? "", /Families were merged/i);

  // --- Fixes 4, 5 & 6: Template validation, category match, English names + languages ---
  await assert.rejects(
    () =>
      createSequence(
        {
          name: "Bad Unknown Tpl",
          category: "service",
          validStages: ["new"],
          steps: [{ stepOrder: 1, templateSlug: "nope", delayWorkingDays: 2 }],
        },
        admin
      ),
    /unknown|inactive/i
  );
  await assert.rejects(
    () =>
      createSequence(
        {
          name: "Bad Visit Tpl",
          category: "service",
          validStages: ["new"],
          steps: [{ stepOrder: 1, templateSlug: "visit_confirmation", delayWorkingDays: 2 }],
        },
        admin
      ),
    /cannot fill/i
  );
  await assert.rejects(
    () =>
      createSequence(
        {
          name: "Bad Category Mix",
          category: "marketing",
          validStages: ["new"],
          steps: [{ stepOrder: 1, templateSlug: "seq_new_enquiry_1", delayWorkingDays: 2 }],
        },
        admin
      ),
    /cannot be used in a marketing sequence/i
  );

  const { templateOptions } = await listSequences(admin);
  assert.ok(
    !templateOptions.some((t) => t.slug === "visit_confirmation"),
    "Visit templates must not be offered in sequence template list"
  );
  const step1Opt = templateOptions.find((t) => t.slug === "seq_new_enquiry_1");
  assert.ok(step1Opt, "Starter step 1 template present in templateOptions");
  assert.match(step1Opt.name, /New enquiry follow-up/i, "Must show English template name");
  assert.deepEqual(step1Opt.languages, ["en", "sw"]);

  // --- Fix 7: My day "Answer these first" shows second guardian's name/phone and Reply + Call ---
  const fam7 = await createTestEnquiry(officer1, {
    suffix: `FIX7_${Date.now()}`,
    email: `primary7.${Date.now()}@example.invalid`,
  });
  const secondEmail = `second7.${Date.now()}@example.invalid`;
  const secondPhone = "+254799771122";
  await db.insert(guardians).values({
    familyId: fam7.familyId,
    name: "Second Guardian Grace",
    relationship: "Mother",
    phonePrimary: secondPhone,
    email: secondEmail,
    preferredLanguage: "en",
  });
  await simulateFakeInboundEmail(
    {
      fromEmail: secondEmail,
      fromName: "Second Guardian Grace",
      subject: "Follow up question from second guardian",
      bodyText: "Hello, I am the second guardian asking about fees.",
    },
    admin
  );
  await processInboundMailbox();

  const myDay = await getMyDayData(officer1);
  const hit = myDay.answerFirst.find((a) => a.familyId === fam7.familyId);
  assert.ok(hit, "Family must appear in My day Answer these first");
  assert.equal(hit.guardianName, "Second Guardian Grace", "Must show the second guardian who emailed");
  assert.equal(hit.guardianPhone, secondPhone, "Must show the second guardian's phone number");
  assert.equal(hit.guardianEmail, secondEmail);
  assert.equal(hit.hasInboundEmail, true);
  assert.ok(hit.inboundEmailId, "inboundEmailId populated for Reply button");

  // --- Fix 8: Reply arriving during release gives clear wording ---
  const raceEmail = `race8.${Date.now()}@example.invalid`;
  const fam8 = await createTestEnquiry(admin, { suffix: `FIX8_${Date.now()}`, email: raceEmail });
  const enrol8 = await startSequenceForApplication(
    {
      familyId: fam8.familyId,
      applicationId: fam8.applicationId,
      sequenceId: starter.id,
      guardianId: fam8.guardianId,
    },
    admin
  );
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol8.id));
  await processDueSequenceDrafts(new Date());
  const [raceDraft] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol8.id))
    .limit(1);
  await simulateFakeInboundEmail(
    {
      fromEmail: raceEmail,
      fromName: "Parent Race8",
      subject: "Replied just now",
      bodyText: "We are ready to visit.",
    },
    admin
  );
  await processInboundMailbox();
  await assert.rejects(
    () =>
      releaseOutboundMessage(
        raceDraft.id,
        {
          expectedContentHash: raceDraft.contentHash ?? "",
          overrideQuietHours: true,
          overrideReason: "Race wording test",
        },
        admin
      ),
    /The parent has just replied, so this follow-up was stopped\./
  );

  // Clean up & reset starter sequence back to OFF (default seeded state)
  await stopSequenceEnrolmentById(enrol1.id, "Cleanup", admin);
  await stopSequenceEnrolmentById(enrol2.id, "Cleanup", admin);
  await updateSequence(starter.id, { isActive: false }, admin);
});

test("Merge with combined guardians + undo restores original guardian on active sequence so next step drafts cleanly", async () => {
  const admin = await getUserByRole("super_admin");
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);

  await updateSequence(starter.id, { isActive: true }, admin);

  const srcEmail = `comb.src.${Date.now()}@example.invalid`;
  const tgtEmail = `comb.tgt.${Date.now()}@example.invalid`;
  const src = await createTestEnquiry(admin, {
    suffix: `COMB_SRC_${Date.now()}`,
    email: srcEmail,
  });
  const tgt = await createTestEnquiry(admin, {
    suffix: `COMB_TGT_${Date.now()}`,
    email: tgtEmail,
  });

  // Start a running sequence on the source child
  const srcEnrol = await startSequenceForApplication(
    {
      familyId: src.familyId,
      applicationId: src.applicationId,
      sequenceId: starter.id,
      guardianId: src.guardianId,
    },
    admin
  );

  // Merge src into tgt, combining the two guardians (children stay separate)
  const mergeRow = await executeFamilyMerge({
    sourceFamilyId: src.familyId,
    targetFamilyId: tgt.familyId,
    combineGuardians: [
      {
        sourceGuardianId: src.guardianId,
        targetGuardianId: tgt.guardianId,
      },
    ],
    actor: admin,
  });

  // Confirm sequence was remapped to surviving guardian during merge
  const [afterMerge] = await db
    .select({
      familyId: sequenceEnrolments.familyId,
      guardianId: sequenceEnrolments.guardianId,
      status: sequenceEnrolments.status,
    })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, srcEnrol.id))
    .limit(1);
  assert.equal(afterMerge.status, "active");
  assert.equal(afterMerge.familyId, tgt.familyId);
  assert.equal(afterMerge.guardianId, tgt.guardianId);

  // Undo the merge -> sequence must return to source family AND original source guardian
  await undoFamilyMerge({ mergeId: mergeRow.id, actor: admin });
  const [afterUndo] = await db
    .select({
      familyId: sequenceEnrolments.familyId,
      guardianId: sequenceEnrolments.guardianId,
      status: sequenceEnrolments.status,
    })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, srcEnrol.id))
    .limit(1);
  assert.equal(afterUndo.status, "active");
  assert.equal(afterUndo.familyId, src.familyId);
  assert.equal(
    afterUndo.guardianId,
    src.guardianId,
    "Undo merge must restore the original guardian on the active sequence"
  );

  // Make the next step due and run the job -> draft must be created for the original guardian!
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, srcEnrol.id));
  await processDueSequenceDrafts(new Date());

  const [enrolAfterJob] = await db
    .select({ status: sequenceEnrolments.status })
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.id, srcEnrol.id))
    .limit(1);
  assert.equal(enrolAfterJob.status, "active", "Sequence must NOT stop after undo");

  const drafts = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, srcEnrol.id));
  assert.equal(drafts.length, 1, "A draft must be created for the next step");
  assert.equal(drafts[0].familyId, src.familyId);
  assert.equal(drafts[0].guardianId, src.guardianId);
  assert.equal(drafts[0].toEmail, srcEmail);

  // Clean up & reset starter sequence back to OFF
  await stopSequenceEnrolmentById(srcEnrol.id, "Cleanup", admin);
  await updateSequence(starter.id, { isActive: false }, admin);
});

test("Part A #1 & #2: Placeholder child names blocked with plain release message, rebuilt on Edit child (unedited only), and unknown stages refused", async () => {
  const admin = await getUserByRole("super_admin");
  const [starter] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.slug, "new_enquiry_follow_up"))
    .limit(1);
  await updateSequence(starter.id, { isActive: true }, admin);

  // Part A #2: Unknown stages refused with a clear message (never silently dropped)
  await assert.rejects(
    () =>
      createSequence(
        {
          name: "Bad Stage Sequence",
          category: "service",
          validStages: ["new", "visit_booked"],
          steps: [{ stepOrder: 1, templateSlug: "seq_new_enquiry_1", delayWorkingDays: 2 }],
        },
        admin
      ),
    /Unknown application stage.*"visit_booked"/i
  );
  await assert.rejects(
    () =>
      updateSequence(
        starter.id,
        { validStages: ["new", "interview_assessment"] },
        admin
      ),
    /Unknown application stage.*"interview_assessment"/i
  );

  // Part A #1: Placeholder child names ("Child (to confirm)" & "Child (not named yet)")
  const enq1 = await createTestEnquiry(admin, { suffix: `PH1_${Date.now()}` });
  const [app1] = await db
    .select({ childId: applications.childId, gradeId: applications.gradeId })
    .from(applications)
    .where(eq(applications.id, enq1.applicationId))
    .limit(1);

  // Set placeholder name "Child (to confirm)" and clear grade
  await db
    .update(children)
    .set({ name: "Child (to confirm)" })
    .where(eq(children.id, app1.childId));
  await db
    .update(applications)
    .set({ gradeId: null })
    .where(eq(applications.id, enq1.applicationId));

  // buildMergeFieldValues (used by manual, visit, offer, missing-doc emails) must omit child_name
  const mergeVals1 = await buildMergeFieldValues({
    familyId: enq1.familyId,
    guardianId: enq1.guardianId,
    applicationId: enq1.applicationId,
    language: "en",
  });
  assert.equal(mergeVals1.values.child_name, undefined, "Placeholder 'Child (to confirm)' must not merge");

  // Also verify "Child (not named yet)"
  await db
    .update(children)
    .set({ name: "Child (not named yet)" })
    .where(eq(children.id, app1.childId));
  const mergeVals2 = await buildMergeFieldValues({
    familyId: enq1.familyId,
    guardianId: enq1.guardianId,
    applicationId: enq1.applicationId,
    language: "en",
  });
  assert.equal(mergeVals2.values.child_name, undefined, "Placeholder 'Child (not named yet)' must not merge");

  // Preview allows starting but flags missingChildName & missingGrade
  const preview = await previewSequenceStart(
    {
      familyId: enq1.familyId,
      applicationId: enq1.applicationId,
      sequenceId: starter.id,
      guardianId: enq1.guardianId,
    },
    admin
  );
  assert.equal(preview.eligible, true);
  assert.equal(preview.missingChildName, true);
  assert.equal(preview.missingGrade, true);
  assert.ok(preview.steps[0].body.includes("{{child_name}}"), "Preview leaves {{child_name}} unresolved");

  // Start sequence & draft step 1 -> {{child_name}} and {{grade_name}} stay unresolved
  const enrol1 = await startSequenceForApplication(
    {
      familyId: enq1.familyId,
      applicationId: enq1.applicationId,
      sequenceId: starter.id,
      guardianId: enq1.guardianId,
    },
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
  assert.ok(draft1);
  assert.ok(draft1.body.includes("{{child_name}}"));
  assert.ok(draft1.body.includes("{{grade_name}}"));

  // Releasing must fail with plain-English message
  await assert.rejects(
    () =>
      releaseOutboundMessage(
        draft1.id,
        {
          expectedContentHash: draft1.contentHash ?? "",
          overrideQuietHours: true,
          overrideReason: "Test placeholder block",
        },
        admin
      ),
    /Add the child's name and grade before releasing\./
  );

  // Edit child to add real name & grade -> unedited waiting draft is rebuilt automatically!
  await updateChildApplicationDetails({
    applicationId: enq1.applicationId,
    childName: "Amara Ochieng",
    gradeId: app1.gradeId ?? undefined,
    actor: admin,
  });

  const [rebuiltDraft] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, draft1.id))
    .limit(1);
  assert.ok(rebuiltDraft.body.includes("Amara Ochieng"), "Unedited draft rebuilt with real child name");
  assert.ok(!rebuiltDraft.body.includes("{{child_name}}"), "{{child_name}} resolved after Edit child");
  assert.ok(!rebuiltDraft.body.includes("{{grade_name}}"), "{{grade_name}} resolved after Edit child");

  // Now test that an EDITED waiting draft is left alone when Edit child runs
  const enq2 = await createTestEnquiry(admin, { suffix: `PH2_${Date.now()}` });
  const [app2] = await db
    .select({ childId: applications.childId, gradeId: applications.gradeId })
    .from(applications)
    .where(eq(applications.id, enq2.applicationId))
    .limit(1);
  await db.update(children).set({ name: "Child (to confirm)" }).where(eq(children.id, app2.childId));

  const enrol2 = await startSequenceForApplication(
    {
      familyId: enq2.familyId,
      applicationId: enq2.applicationId,
      sequenceId: starter.id,
      guardianId: enq2.guardianId,
    },
    admin
  );
  await db
    .update(sequenceEnrolments)
    .set({ nextStepAt: new Date(Date.now() - 60_000) })
    .where(eq(sequenceEnrolments.id, enrol2.id));
  await processDueSequenceDrafts(new Date());

  const [draft2] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.sequenceEnrolmentId, enrol2.id))
    .limit(1);
  await editOutboundMessage(
    draft2.id,
    { subject: "Hand-edited subject for Jabari", body: "Hand-edited body for Jabari." },
    admin
  );

  await updateChildApplicationDetails({
    applicationId: enq2.applicationId,
    childName: "Jabari Wanjala",
    gradeId: app2.gradeId ?? undefined,
    actor: admin,
  });

  const [editedAfterUpdate] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, draft2.id))
    .limit(1);
  assert.equal(
    editedAfterUpdate.body,
    "Hand-edited body for Jabari.",
    "Edited waiting draft must be left alone when Edit child runs"
  );

  // Cleanup & reset starter sequence OFF
  await stopSequenceEnrolmentById(enrol1.id, "Cleanup", admin);
  await stopSequenceEnrolmentById(enrol2.id, "Cleanup", admin);
  await updateSequence(starter.id, { isActive: false }, admin);
});
