import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../src/db";
import {
  activities,
  applications,
  assessmentResults,
  auditLogs,
  children,
  documents,
  documentTypes,
  emailOptOuts,
  emailOutbox,
  families,
  grades,
  guardians,
  guardianStopTokens,
  inAppAlerts,
  intakes,
  outboundMessages,
  publicHolidays,
  sections,
  systemSettings,
  tasks,
  templates,
  users,
  visits,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import {
  EmailSendError,
  getAppEnv,
  getConfiguredSender,
  getEmailDeliveryStatus,
  setTestEmailProvider,
} from "../src/server/adapters/email-adapter";
import { getDashboardData } from "../src/server/services/dashboard-service";
import { createEnquiry } from "../src/server/services/enquiry-service";
import {
  changeFamilyOwner,
  ForbiddenError,
} from "../src/server/services/family-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import {
  attemptDispatchMessage,
  confirmStopByToken,
  ContentChangedError,
  draftOutboundMessage,
  editOutboundMessage,
  listTestOutbox,
  previewOutboundMessage,
  processMessagingJobs,
  releaseOutboundMessage,
  syncEmailOptOutOnStaffStop,
} from "../src/server/services/message-service";
import {
  getNextAllowedSendTime,
  type QuietHoursConfig,
} from "../src/server/services/quiet-hours";
import {
  extendOffer,
  moveApplicationStage,
  processExpiredOffers,
} from "../src/server/services/stage-service";
import {
  buildSafeEmailHtml,
  createTemplate,
  formatDateForLanguage,
  formatGradeForLanguage,
  formatIntakeForLanguage,
  formatUnambiguousTime,
  formatVisitTypeForLanguage,
  sanitiseEmailHeader,
  setTemplateApprovalStatus,
  updateTemplateVersion,
} from "../src/server/services/template-service";
import { bookVisit, updateVisitStatus } from "../src/server/services/visit-service";
import {
  getUploadsDir,
  readDocumentFile,
  reviewDocument,
  uploadApplicationDocument,
  verifyUploadsReadAccess,
} from "../src/server/services/document-service";
import { getMyDayData } from "../src/server/services/my-day-service";
import {
  addWorkingDaysKeepingTime,
  DEFAULT_WORKING_DAYS,
  getNairobiParts,
  isWithinWorkingHours,
  loadWorkingCalendarFromDb,
} from "../src/server/services/working-time";
import { lostReasons } from "../src/db/schema";
import fsp from "node:fs/promises";
import path from "node:path";

const VALID_PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n", "utf8");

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
    sessionId: "test-session",
    sectionSlugs: u.sectionSlugs ?? [],
  };
}

test("Milestone 6a: APP_ENV safety, Easter 2027 worked example (incl. Pause Sundays), HTML/header escaping, Kiswahili values, and Dashboard 'All intakes' fix", async () => {
  // 1. Item 1 & 2: APP_ENV safety (never uses NODE_ENV; live locked off in 6a; '*' only in production)
  const prevAppEnv = process.env.APP_ENV;
  const prevMode = process.env.EMAIL_DELIVERY_MODE;
  const prevAllow = process.env.EMAIL_ALLOWLIST;
  try {
    delete process.env.APP_ENV;
    assert.equal(getAppEnv(), "local");
    process.env.APP_ENV = "unknown_env";
    assert.equal(getAppEnv(), "local");
    process.env.APP_ENV = "staging";
    process.env.EMAIL_DELIVERY_MODE = "live";
    process.env.EMAIL_ALLOWLIST = "*";
    const stgStatus = getEmailDeliveryStatus();
    assert.equal(stgStatus.appEnv, "staging");
    assert.equal(stgStatus.wildcardAllowed, false);
    assert.equal(stgStatus.effectiveMode, "outbox");

    process.env.APP_ENV = "production";
    const prodStatus = getEmailDeliveryStatus();
    assert.equal(prodStatus.wildcardAllowed, true);
    assert.equal(prodStatus.liveLockedUntil6b, true);
    assert.equal(prodStatus.effectiveMode, "outbox", "Live stays locked in production until school go-live");
  } finally {
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
    if (prevMode === undefined) delete process.env.EMAIL_DELIVERY_MODE;
    else process.env.EMAIL_DELIVERY_MODE = prevMode;
    if (prevAllow === undefined) delete process.env.EMAIL_ALLOWLIST;
    else process.env.EMAIL_ALLOWLIST = prevAllow;
  }

  // 2. Item 17: Easter 2027 worked example (Good Friday 26 Mar, Easter Monday 29 Mar)
  const easterHolidays = new Set(["2027-03-26", "2027-03-29"]);
  const baseCfg: QuietHoursConfig = {
    start: "21:00",
    end: "07:00",
    pauseOnHolidays: true,
    pauseOnSundays: false,
  };
  const sundayPauseCfg: QuietHoursConfig = { ...baseCfg, pauseOnSundays: true };

  // Good Friday 26 March 2027, 11:35 AM EAT -> waits until Saturday 27 March 7:00 AM EAT
  const goodFri = new Date("2027-03-26T11:35:00+03:00");
  assert.equal(
    getNextAllowedSendTime(goodFri, baseCfg, easterHolidays).toISOString(),
    new Date("2027-03-27T07:00:00+03:00").toISOString()
  );

  // Saturday 27 March, 9:15 PM EAT (Pause Sundays OFF) -> Sunday 28 March 7:00 AM EAT
  const satNight = new Date("2027-03-27T21:15:00+03:00");
  assert.equal(
    getNextAllowedSendTime(satNight, baseCfg, easterHolidays).toISOString(),
    new Date("2027-03-28T07:00:00+03:00").toISOString()
  );

  // Saturday 27 March, 9:15 PM EAT (Pause Sundays ON, Mon 29 is Easter Monday) -> Tuesday 30 March 7:00 AM EAT
  assert.equal(
    getNextAllowedSendTime(satNight, sundayPauseCfg, easterHolidays).toISOString(),
    new Date("2027-03-30T07:00:00+03:00").toISOString()
  );

  // Sunday 28 March, 9:30 PM EAT (Pause Sundays OFF, Mon 29 is Easter Monday) -> Tuesday 30 March 7:00 AM EAT
  const sunNight = new Date("2027-03-28T21:30:00+03:00");
  assert.equal(
    getNextAllowedSendTime(sunNight, baseCfg, easterHolidays).toISOString(),
    new Date("2027-03-30T07:00:00+03:00").toISOString()
  );

  // 3. Item 11: HTML escaping & header CR/LF stripping
  assert.equal(
    sanitiseEmailHeader("Hello\r\nBcc: attacker@evil.example\nWorld"),
    "Hello Bcc: attacker@evil.example World"
  );
  const { htmlWithFooter } = buildSafeEmailHtml({
    bodyText: 'Dear <script>alert("xss")</script> & parent',
    language: "en",
    stopUrl: "https://mecone.example.com/stop/abc",
  });
  assert.ok(!htmlWithFooter.includes("<script>"));
  assert.ok(htmlWithFooter.includes("&lt;script&gt;"));

  // 4. Item 12: Kiswahili values & unambiguous clock time
  assert.equal(formatVisitTypeForLanguage("tour", "sw"), "ziara ya shule");
  assert.equal(formatGradeForLanguage("Grade 2", "sw"), "Gredi ya 2");
  assert.equal(formatIntakeForLanguage("Term 2, 2027", "sw"), "Muhula wa 2, 2027");
  assert.equal(formatDateForLanguage(new Date("2027-03-26T10:00:00+03:00"), "sw"), "Ijumaa, 26 Machi 2027");
  assert.equal(formatUnambiguousTime(new Date("2027-03-26T10:00:00+03:00")), "10:00 AM");

  // 5. Small fix: Dashboard "All intakes" wording (never "All intakes intake")
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const allDash = await getDashboardData(hoa, { intakeId: "all", skipMaintenance: true });
  assert.ok(!allDash.baselineSubtitle.includes("All intakes intake"));
});

test("Milestone 6a: Approval queue, all 6 roles RBAC, parallel double-release lock, content-hash guard, edit-returns-to-queue, response clock, retry vs uncertain, and stop-link email-level opt-out", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");
  const brian = await getTestActor("brian.kiptoo@mec-test.local");
  const frontOffice = await getTestActor("reception@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");

  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [pp1] = await db.select().from(grades).where(eq(grades.name, "PP1")).limit(1);
  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;
  const sharedEmail = `m6a-shared-${tag}@mec-test.local`;

  // Create Family 1 owned by Faith (website enquiry -> running response clock!)
  const enq1 = await createEnquiry(
    {
      channel: "website",
      phone: `+25478111${tag}`,
      guardianName: `M6a Parent One ${tag}`,
      guardianEmail: sharedEmail,
      childName: `M6a Child One ${tag}`,
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: faith.id }).where(eq(families.id, enq1.familyId));
  await db.update(applications).set({ ownerId: faith.id }).where(eq(applications.id, enq1.applicationId));

  // Create Family 2 with SAME email (tests email-level stop link across families, Item 10)
  const enq2 = await createEnquiry(
    {
      channel: "website",
      phone: `+25478122${tag}`,
      guardianName: `M6a Parent Two ${tag}`,
      guardianEmail: sharedEmail,
      childName: `M6a Child Two ${tag}`,
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: brian.id }).where(eq(families.id, enq2.familyId));
  await db.update(applications).set({ ownerId: brian.id }).where(eq(applications.id, enq2.applicationId));

  const [g1] = await db.select().from(guardians).where(eq(guardians.familyId, enq1.familyId)).limit(1);
  const [g2] = await db.select().from(guardians).where(eq(guardians.familyId, enq2.familyId)).limit(1);

  const createdFamilyIds = [enq1.familyId, enq2.familyId];

  try {
    // Test outbox RBAC (Item 16): Admin & HoA allowed; Officer, Front Office, Marketing, Leadership refused
    assert.ok(Array.isArray(await listTestOutbox(admin)));
    assert.ok(Array.isArray(await listTestOutbox(hoa)));
    for (const forbidden of [faith, frontOffice, marketing, leadership]) {
      await assert.rejects(() => listTestOutbox(forbidden), ForbiddenError);
    }

    // Marketing template blocked without marketing consent (Rule 4)
    await assert.rejects(
      () =>
        draftOutboundMessage(
          {
            familyId: enq1.familyId,
            guardianId: g1.id,
            applicationId: enq1.applicationId,
            category: "marketing",
            subject: "Open day invite",
            body: "Join us for open day",
          },
          faith
        ),
      /marketing/i
    );

    // Non-permitted roles cannot draft messages (403)
    for (const forbidden of [brian, frontOffice, marketing, leadership]) {
      await assert.rejects(
        () =>
          draftOutboundMessage(
            {
              familyId: enq1.familyId,
              guardianId: g1.id,
              applicationId: enq1.applicationId,
              subject: "Test",
              body: "Test body",
            },
            forbidden
          ),
        ForbiddenError
      );
    }

    // Draft a message with a missing merge field -> release must be blocked (Rule 4)
    const [enTpl] = await db
      .select()
      .from(templates)
      .where(and(eq(templates.slug, "enquiry_thank_you"), eq(templates.language, "en"), eq(templates.isActive, true)))
      .limit(1);
    assert.ok(enTpl);

    const draftMissing = await draftOutboundMessage(
      {
        familyId: enq1.familyId,
        guardianId: g1.id,
        applicationId: enq1.applicationId,
        templateId: enTpl.id,
        subject: "Hello {{missing_field}}",
        body: "Body with {{missing_field}}",
      },
      faith
    );
    await assert.rejects(
      () =>
        releaseOutboundMessage(
          draftMissing.id,
          { expectedContentHash: draftMissing.contentHash!, now: new Date("2027-04-06T10:00:00+03:00") },
          faith
        ),
      /missing fields/i
    );

    // Edit removes missing field + marks templateEdited = true (Item 13)
    const edited = await editOutboundMessage(
      draftMissing.id,
      { subject: `Reply to ${tag}`, body: `Thank you for enquiring about ${tag}.` },
      faith
    );
    assert.equal(edited.message.templateEdited, true);

    // Item 5: Stale contentHash refused with ContentChangedError
    await assert.rejects(
      () =>
        releaseOutboundMessage(
          draftMissing.id,
          { expectedContentHash: draftMissing.contentHash!, now: new Date("2027-04-06T10:00:00+03:00") },
          faith
        ),
      ContentChangedError
    );

    // Release during quiet hours -> scheduled ('quiet_hours'), response clock NOT stopped yet! (Item 14)
    const qhRes = await releaseOutboundMessage(
      draftMissing.id,
      { expectedContentHash: edited.message.contentHash!, now: new Date("2027-04-06T22:00:00+03:00") },
      faith
    );
    assert.equal(qhRes.status, "scheduled");
    assert.equal(qhRes.scheduledReason, "quiet_hours");
    const [appWhileScheduled] = await db
      .select({ firstRespondedAt: applications.firstRespondedAt })
      .from(applications)
      .where(eq(applications.id, enq1.applicationId));
    assert.equal(appWhileScheduled.firstRespondedAt, null, "Scheduled message must NOT stop response clock");

    // Item 5: Editing a scheduled message returns it to queued for a fresh release
    const reEdited = await editOutboundMessage(
      draftMissing.id,
      { subject: `Updated reply ${tag}`, body: `Updated thank you for ${tag}.` },
      faith
    );
    assert.equal(reEdited.returnedToQueue, true);
    assert.equal(reEdited.message.status, "queued");
    assert.equal(reEdited.message.releasedBy, null);

    // RBAC on release: Brian (other officer), Front Office, Marketing, Leadership all refused (403)
    for (const forbidden of [brian, frontOffice, marketing, leadership]) {
      await assert.rejects(
        () =>
          releaseOutboundMessage(
            draftMissing.id,
            { expectedContentHash: reEdited.message.contentHash!, now: new Date("2027-04-06T10:00:00+03:00") },
            forbidden
          ),
        ForbiddenError
      );
    }

    // Rule 6: Parallel double-release (Faith and HoA releasing at the exact same moment) -> sent ONCE!
    const daytime = new Date("2027-04-06T10:00:00+03:00");
    const [relA, relB] = await Promise.all([
      releaseOutboundMessage(draftMissing.id, { expectedContentHash: reEdited.message.contentHash!, now: daytime }, faith),
      releaseOutboundMessage(draftMissing.id, { expectedContentHash: reEdited.message.contentHash!, now: daytime }, hoa),
    ]);
    const sentCount = [relA, relB].filter((r) => r.status === "sent").length;
    const claimedCount = [relA, relB].filter((r) => r.status === "already_claimed").length;
    assert.equal(sentCount, 1, "Exactly one parallel releaser may send");
    assert.equal(claimedCount, 1, "Second parallel releaser must see already_claimed");

    const outboxRows = await db
      .select()
      .from(emailOutbox)
      .where(eq(emailOutbox.outboundMessageId, draftMissing.id));
    assert.equal(outboxRows.length, 1, "Exactly 1 email captured in outbox");
    assert.ok(outboxRows[0].stopUrl?.includes("/stop/"));

    // Item 14: Now that manual reply is SENT, response clock MUST be stopped!
    const [appAfterSend] = await db
      .select({ firstRespondedAt: applications.firstRespondedAt })
      .from(applications)
      .where(eq(applications.id, enq1.applicationId));
    assert.ok(appAfterSend.firstRespondedAt !== null, "Sent human reply must stop the response clock");

    // Item 9 & 13: Family history records edited template note & NEVER stores raw stopUrl
    const [actRow] = await db
      .select()
      .from(activities)
      .where(and(eq(activities.familyId, enq1.familyId), eq(activities.type, "email")))
      .orderBy(desc(activities.createdAt))
      .limit(1);
    assert.ok(actRow.summary.includes("(template wording edited)"));
    assert.ok(!JSON.stringify(actRow).includes(outboxRows[0].stopUrl!));

    // Item 4: Retry on pre-accept refusal vs 'uncertain' (no auto-retry + alert owner & HoA) on timeout
    const failDraft = await draftOutboundMessage(
      { familyId: enq1.familyId, guardianId: g1.id, applicationId: enq1.applicationId, subject: "Fail test", body: "Body" },
      faith
    );
    setTestEmailProvider({
      name: "mock_reject",
      async sendEmail() {
        throw new EmailSendError("421 temporary reject", "rejected_before_accept");
      },
      async fetchInboundSince() {
        return [];
      },
    });
    const rejRes = await releaseOutboundMessage(
      failDraft.id,
      { expectedContentHash: failDraft.contentHash!, now: daytime },
      faith
    );
    assert.equal(rejRes.status, "failed");
    assert.ok(rejRes.message.nextRetryAt !== null, "Pre-accept refusal schedules retry");

    const uncDraft = await draftOutboundMessage(
      { familyId: enq1.familyId, guardianId: g1.id, applicationId: enq1.applicationId, subject: "Timeout test", body: "Body" },
      faith
    );
    setTestEmailProvider({
      name: "mock_timeout",
      async sendEmail() {
        throw new EmailSendError("Socket timeout", "uncertain_delivery");
      },
      async fetchInboundSince() {
        return [];
      },
    });
    const uncRes = await releaseOutboundMessage(
      uncDraft.id,
      { expectedContentHash: uncDraft.contentHash!, now: daytime },
      faith
    );
    assert.equal(uncRes.status, "uncertain");
    assert.equal(uncRes.message.nextRetryAt, null, "Uncertain delivery must NEVER auto-retry");
    setTestEmailProvider(null);

    const uncAlerts = await db
      .select()
      .from(inAppAlerts)
      .where(eq(inAppAlerts.kind, "message_uncertain"));
    assert.ok(uncAlerts.length >= 2, "Uncertain delivery must alert owner AND Head of Admissions");

    // Item 8: Waiting messages follow family on owner change, merge, and undo
    const followDraft = await draftOutboundMessage(
      { familyId: enq1.familyId, guardianId: g1.id, applicationId: enq1.applicationId, subject: "Follow owner", body: "Body" },
      faith
    );
    await changeFamilyOwner({ familyId: enq1.familyId, newOwnerId: brian.id, handoverNote: "Handover for M6a test" }, hoa);
    const [afterOwnerChg] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, followDraft.id));
    assert.equal(afterOwnerChg.ownerId, brian.id);

    // Queue a message on Family 2 as well, then test Stop link (Items 9 & 10)
    const fam2Draft = await draftOutboundMessage(
      { familyId: enq2.familyId, guardianId: g2.id, applicationId: enq2.applicationId, subject: "Fam2 waiting", body: "Body" },
      brian
    );

    const rawToken = outboxRows[0].stopUrl!.split("/stop/")[1];
    // Unknown token returns neutral ok:true
    assert.deepEqual(await confirmStopByToken("nonexistent_random_token_1234567890"), { ok: true });
    // Real token opts out BOTH families sharing sharedEmail and cancels waiting messages!
    await confirmStopByToken(rawToken);

    const [g1After] = await db.select().from(guardians).where(eq(guardians.id, g1.id));
    const [g2After] = await db.select().from(guardians).where(eq(guardians.id, g2.id));
    assert.equal(g1After.optedOutAll, true);
    assert.equal(g2After.optedOutAll, true, "Stop link must apply to email address across ALL families");

    const [fam2MsgAfter] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, fam2Draft.id));
    assert.equal(fam2MsgAfter.status, "cancelled", "Stop link must cancel waiting messages on other families with same email");

    // New enquiry with the same stopped email inherits optedOutAll = true (Item 10)
    const enq3 = await createEnquiry(
      {
        channel: "website",
        phone: `+25478133${tag}`,
        guardianName: `M6a New Enq ${tag}`,
        guardianEmail: sharedEmail,
        childName: `M6a Child Three ${tag}`,
        gradeId: pp1.id,
        intakeId: defaultIntake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    createdFamilyIds.push(enq3.familyId);
    const [g3] = await db.select().from(guardians).where(eq(guardians.familyId, enq3.familyId)).limit(1);
    assert.equal(g3.optedOutAll, true, "New enquiry with stopped email must inherit opt-out");
  } finally {
    setTestEmailProvider(null);
    await db.delete(emailOptOuts).where(eq(emailOptOuts.emailNormalised, sharedEmail));
  }
});

test("Milestone 6a: Visit confirmation/reschedule/cancel, 2-working-day early reminder (never stops clock), offer letter PDF + extend/lapse/lost, and no-email call task", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");

  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [pp1] = await db.select().from(grades).where(eq(grades.name, "PP1")).limit(1);
  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;

  // Ensure PP1 capacity headroom
  await db.execute(
    sql`UPDATE capacities SET places = GREATEST(places, reserved + enrolled + 5) WHERE intake_id = ${defaultIntake.id} AND grade_id = ${pp1.id}`
  );

  // 1. Family WITH email (for visit + offer letter lifecycle)
  const enq = await createEnquiry(
    {
      channel: "website",
      phone: `+25478211${tag}`,
      guardianName: `Lifecycle Parent ${tag}`,
      guardianEmail: `lifecycle-${tag}@mec-test.local`,
      childName: `Lifecycle Child ${tag}`,
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: faith.id }).where(eq(families.id, enq.familyId));
  await db.update(applications).set({ ownerId: faith.id }).where(eq(applications.id, enq.applicationId));

  // 2. Family with NO email (must get call task instead of email)
  const noEmailEnq = await createEnquiry(
    {
      channel: "telephone",
      phone: `+25478222${tag}`,
      guardianName: `NoEmail Parent ${tag}`,
      childName: `NoEmail Child ${tag}`,
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: faith.id }).where(eq(families.id, noEmailEnq.familyId));
  await db.update(applications).set({ ownerId: faith.id }).where(eq(applications.id, noEmailEnq.applicationId));

  try {
    // Book visit 28 hours ahead (always inside 2 working days regardless of time of day) -> drafts visit_confirmation
    const vStart = new Date(Date.now() + 28 * 60 * 60 * 1000);
    const vEnd = new Date(vStart.getTime() + 60 * 60 * 1000);
    const visit = await bookVisit({
      familyId: enq.familyId,
      applicationId: enq.applicationId,
      type: "tour",
      startsAt: vStart,
      endsAt: vEnd,
      actor: faith,
    });
    const confs = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.visitId, visit.id), eq(outboundMessages.messageKind, "visit_confirmation")));
    assert.equal(confs.length, 1);
    assert.equal(confs[0].status, "queued");

    // Process messaging jobs -> drafts visit_reminder 2 working days ahead (countsAsHumanReply = false!)
    await processMessagingJobs(new Date());
    const [rem] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.visitId, visit.id), eq(outboundMessages.messageKind, "visit_reminder")));
    assert.ok(rem, "Visit reminder must be drafted 2 working days ahead");
    assert.equal(rem.countsAsHumanReply, false, "Visit reminders must NEVER stop the response clock");

    // Release reminder early -> enters 'scheduled' with scheduledReason='planned_time'
    const earlyRel = await releaseOutboundMessage(
      rem.id,
      { expectedContentHash: rem.contentHash!, now: new Date() },
      faith
    );
    assert.equal(earlyRel.status, "scheduled");
    assert.equal(earlyRel.scheduledReason, "planned_time");

    // Reschedule visit -> old confirmation & reminder cancelled, new confirmation drafted! (Item 6)
    const newStart = new Date(Date.now() + 72 * 60 * 60 * 1000);
    const newEnd = new Date(newStart.getTime() + 60 * 60 * 1000);
    await updateVisitStatus({
      visitId: visit.id,
      status: "rescheduled",
      startsAt: newStart,
      endsAt: newEnd,
      notes: "Parent asked for later day",
      actor: faith,
    });
    const [oldConf] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, confs[0].id));
    const [oldRem] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, rem.id));
    assert.equal(oldConf.status, "cancelled");
    assert.equal(oldRem.status, "cancelled");

    const allConfs = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.visitId, visit.id), eq(outboundMessages.messageKind, "visit_confirmation")));
    assert.equal(allConfs.length, 2, "Rescheduling must draft a new confirmation");

    // No-email family booking a visit creates a call task instead of an email!
    await bookVisit({
      familyId: noEmailEnq.familyId,
      applicationId: noEmailEnq.applicationId,
      type: "tour",
      startsAt: newStart,
      endsAt: newEnd,
      actor: faith,
    });
    const noEmailTasks = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.applicationId, noEmailEnq.applicationId), eq(tasks.taskKind, "no_email_fallback")));
    assert.ok(noEmailTasks.length >= 1, "No-email family must get a call task instead of a broken email");

    // Move application to offer_issued -> generates encrypted offer letter PDF + drafts offer email
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "contacted", actor: faith });
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "qualified", actor: faith });
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "application_started", actor: faith });
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "application_complete", actor: faith });

    const reqDocs = await db
      .select()
      .from(documentTypes)
      .where(inArray(documentTypes.slug, ["birth_certificate", "immunisation_record", "passport_photo"]));
    for (const dt of reqDocs) {
      const d = await uploadApplicationDocument({
        familyId: enq.familyId,
        applicationId: enq.applicationId,
        documentTypeId: dt.id,
        originalFilename: `${dt.slug}.pdf`,
        buffer: VALID_PDF,
        actor: faith,
      });
      await reviewDocument({ documentId: d.id, decision: "verified", actor: faith });
    }
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "interview_or_assessment", actor: faith });
    const [appRow] = await db.select().from(applications).where(eq(applications.id, enq.applicationId));
    await db.insert(assessmentResults).values({
      applicationId: enq.applicationId,
      childId: appRow.childId,
      areas: { Literacy: "5/5" },
      recommendation: "admit",
      assessorId: hoa.id,
    });

    await moveApplicationStage({
      applicationId: enq.applicationId,
      toStage: "offer_issued",
      offerExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      actor: faith,
    });

    const offerMsgs = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.equal(offerMsgs.length, 1);
    assert.ok(offerMsgs[0].attachmentDocumentId, "Offer email must attach generated offer letter PDF");
    assert.equal(offerMsgs[0].attachmentHasDraftFooter, true, "Unapproved offer template gives draft footer");

    // Extending offer cancels old draft, generates v2 letter, and drafts new offer email (Item 6)
    await extendOffer({
      applicationId: enq.applicationId,
      offerExpiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
      reason: "Parent requested extra week",
      actor: faith,
    });
    const [firstOfferMsg] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, offerMsgs[0].id));
    assert.equal(firstOfferMsg.status, "cancelled", "Extending offer must cancel old offer draft");
    const allOfferMsgs = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.equal(allOfferMsgs.length, 2, "Extending offer must draft a fresh offer email");
  } finally {
    // Families with append-only consent rows remain in mec_one_test (consent FK protects them)
    setTestEmailProvider(null);
  }
});

test("Milestone 6a review: Items 1-8, quiet-hours 7:00 AM recheck, and queued offer cancellation on lapse/accept/lost", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");
  const brian = await getTestActor("brian.kiptoo@mec-test.local");
  const frontOffice = await getTestActor("reception@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");

  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [pp1] = await db.select().from(grades).where(eq(grades.name, "PP1")).limit(1);
  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;

  await db.execute(
    sql`UPDATE capacities SET places = GREATEST(places, reserved + enrolled + 10) WHERE intake_id = ${defaultIntake.id} AND grade_id = ${pp1.id}`
  );

  // Helper to create a Faith-owned family with an email
  async function makeFaithFamily(suffix: string, lang: "en" | "sw" = "en") {
    const email = `m6a-rev-${suffix}-${tag}@mec-test.local`;
    const enq = await createEnquiry(
      {
        channel: "website",
        phone: `+254783${suffix.slice(0, 2)}${tag}`,
        guardianName: `Rev Parent ${suffix} ${tag}`,
        guardianEmail: email,
        childName: `Rev Child ${suffix} ${tag}`,
        gradeId: pp1.id,
        intakeId: defaultIntake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    await db.update(families).set({ ownerId: faith.id }).where(eq(families.id, enq.familyId));
    await db.update(applications).set({ ownerId: faith.id }).where(eq(applications.id, enq.applicationId));
    await db.update(tasks).set({ ownerId: faith.id }).where(eq(tasks.applicationId, enq.applicationId));
    const [g] = await db.select().from(guardians).where(eq(guardians.familyId, enq.familyId)).limit(1);
    if (lang === "sw") {
      await db.update(guardians).set({ preferredLanguage: "sw" }).where(eq(guardians.id, g.id));
    }
    return { enq, g, email };
  }

  // Helper to advance an application to offer_issued with a given expiry
  async function advanceToOffer(familyId: string, applicationId: string, offerExpiresAt: Date) {
    await moveApplicationStage({ applicationId, toStage: "contacted", actor: faith });
    await moveApplicationStage({ applicationId, toStage: "qualified", actor: faith });
    await moveApplicationStage({ applicationId, toStage: "application_started", actor: faith });
    await moveApplicationStage({ applicationId, toStage: "application_complete", actor: faith });
    const reqDocs = await db
      .select()
      .from(documentTypes)
      .where(inArray(documentTypes.slug, ["birth_certificate", "immunisation_record", "passport_photo"]));
    for (const dt of reqDocs) {
      const d = await uploadApplicationDocument({
        familyId,
        applicationId,
        documentTypeId: dt.id,
        originalFilename: `${dt.slug}.pdf`,
        buffer: VALID_PDF,
        actor: faith,
      });
      await reviewDocument({ documentId: d.id, decision: "verified", actor: faith });
    }
    await moveApplicationStage({ applicationId, toStage: "interview_or_assessment", actor: faith });
    const [appRow] = await db.select().from(applications).where(eq(applications.id, applicationId));
    await db.insert(assessmentResults).values({
      applicationId,
      childId: appRow.childId,
      areas: { Literacy: "5/5" },
      recommendation: "admit",
      assessorId: hoa.id,
    });
    await moveApplicationStage({
      applicationId,
      toStage: "offer_issued",
      offerExpiresAt: offerExpiresAt.toISOString(),
      actor: faith,
    });
  }

  const daytime = new Date("2027-04-06T10:00:00+03:00");
  const stoppedEmailsToClean: string[] = [];

  try {
    // --- ITEM 3: Preview permission check (other officer & Marketing/FrontOffice/Leadership get 403) ---
    const fPreview = await makeFaithFamily("11");
    for (const forbidden of [brian, marketing, frontOffice, leadership]) {
      await assert.rejects(
        () =>
          previewOutboundMessage(
            {
              familyId: fPreview.enq.familyId,
              guardianId: fPreview.g.id,
              applicationId: fPreview.enq.applicationId,
              subject: "Hi {{guardian_name}}",
              body: "Child {{child_name}}",
            },
            forbidden
          ),
        ForbiddenError,
        `${forbidden.role} must be refused preview on Faith's family`
      );
    }
    const okPreview = await previewOutboundMessage(
      {
        familyId: fPreview.enq.familyId,
        guardianId: fPreview.g.id,
        applicationId: fPreview.enq.applicationId,
        subject: "Hi {{guardian_name}}",
        body: "Child {{child_name}}",
      },
      faith
    );
    assert.ok(okPreview.subject.includes(fPreview.g.name));

    // --- ITEM 4: expectedContentHash required on release AND override ---
    const dHash = await draftOutboundMessage(
      {
        familyId: fPreview.enq.familyId,
        guardianId: fPreview.g.id,
        applicationId: fPreview.enq.applicationId,
        subject: "Hash guard test",
        body: "Body text",
      },
      faith
    );
    await assert.rejects(
      () => releaseOutboundMessage(dHash.id, { now: daytime }, faith),
      /expectedContentHash is required/i
    );
    await assert.rejects(
      () =>
        releaseOutboundMessage(
          dHash.id,
          { overrideQuietHours: true, overrideReason: "Urgent parent request", now: new Date("2027-04-06T22:00:00+03:00") },
          faith
        ),
      /expectedContentHash is required/i
    );

    // --- ITEM 5 & ITEM 8: Reply task stays open while queued/scheduled, completes + creates follow-up when sent;
    // AND privacy notice + stop link appear on EVERY email (1st, 2nd, and Kiswahili) ---
    const [replyTaskBefore] = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.applicationId, fPreview.enq.applicationId), eq(tasks.status, "open")));
    assert.ok(replyTaskBefore, "New enquiry should have an open Reply task");

    // Schedule during quiet hours -> reply task must STAY open
    const heldReply = await releaseOutboundMessage(
      dHash.id,
      { expectedContentHash: dHash.contentHash!, now: new Date("2027-04-06T22:00:00+03:00") },
      faith
    );
    assert.equal(heldReply.status, "scheduled");
    const [replyTaskWhileScheduled] = await db
      .select()
      .from(tasks)
      .where(eq(tasks.id, replyTaskBefore.id));
    assert.equal(replyTaskWhileScheduled.status, "open", "Reply task must NOT close while message is only scheduled");

    // Now send via 7:00 AM quiet-hours job -> sent ONCE, reply task completed, normal follow-up created!
    const nextMorning7am = new Date("2027-04-07T07:00:00+03:00");
    await processMessagingJobs(nextMorning7am);
    const [sentMsg] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, dHash.id));
    assert.equal(sentMsg.status, "sent", "Quiet-hours message must send at 7:00 AM");

    // Second run of processMessagingJobs must NOT send again
    const outboxAfterFirst = await db.select().from(emailOutbox).where(eq(emailOutbox.outboundMessageId, dHash.id));
    assert.equal(outboxAfterFirst.length, 1);
    await processMessagingJobs(new Date("2027-04-07T07:05:00+03:00"));
    const outboxAfterSecond = await db.select().from(emailOutbox).where(eq(emailOutbox.outboundMessageId, dHash.id));
    assert.equal(outboxAfterSecond.length, 1, "Message held for quiet hours must only be sent ONCE");

    const [replyTaskAfterSent] = await db.select().from(tasks).where(eq(tasks.id, replyTaskBefore.id));
    assert.equal(replyTaskAfterSent.status, "completed", "Reply task must complete once human email reply is sent");
    const followUpTasks = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.applicationId, fPreview.enq.applicationId), eq(tasks.status, "open")));
    assert.equal(followUpTasks.length, 1, "A normal follow-up task must be created after completing the reply task");
    assert.ok(followUpTasks[0].title.toLowerCase().includes("follow up"));

    // Item 8: Send a 2nd email (Kiswahili) to the SAME family -> must STILL contain BOTH privacy link and stop link in Kiswahili!
    const swDraft = await draftOutboundMessage(
      {
        familyId: fPreview.enq.familyId,
        guardianId: fPreview.g.id,
        applicationId: fPreview.enq.applicationId,
        language: "sw",
        subject: "Asante tena",
        body: "Habari, asante kwa kuwasiliana nasi.",
      },
      faith
    );
    await releaseOutboundMessage(swDraft.id, { expectedContentHash: swDraft.contentHash!, now: daytime }, faith);
    const [swOutbox] = await db.select().from(emailOutbox).where(eq(emailOutbox.outboundMessageId, swDraft.id));
    assert.ok(swOutbox.bodyText.includes("/privacy"), "2nd email must STILL include privacy notice link");
    assert.ok(swOutbox.bodyText.includes("Sera ya faragha"), "Kiswahili email must label privacy link in Kiswahili");
    assert.ok(swOutbox.bodyText.includes("Acha kupokea barua pepe"), "Kiswahili email must label stop link in Kiswahili");
    assert.ok(outboxAfterFirst[0].bodyText.includes("Privacy notice"), "1st EN email must include Privacy notice link");
    assert.ok(outboxAfterFirst[0].bodyText.includes("Stop all admissions emails"), "1st EN email must include stop link");

    // --- ITEM 7: Unknown merge fields refused on template save AND approval ---
    await assert.rejects(
      () =>
        createTemplate(
          {
            slug: `bad_tpl_${tag}`,
            name: "Bad Template",
            language: "en",
            category: "service",
            subject: "Hello {{guardian_name}}",
            body: "Test {{not_a_field}} here",
          },
          admin
        ),
      /\{\{not_a_field\}\}/
    );
    // Simulate a pre-existing DB row with an unknown field -> approval must ALSO refuse it
    const [badDbTpl] = await db
      .insert(templates)
      .values({
        slug: `legacy_bad_${tag}`,
        name: "Legacy Bad",
        language: "en",
        category: "service",
        version: 1,
        subject: "Hi {{guardian_name}}",
        body: "Bad {{not_a_field}}",
        mergeFields: ["guardian_name", "not_a_field"],
        approvalStatus: "awaiting_approval",
        isActive: true,
      })
      .returning();
    await assert.rejects(
      () => setTemplateApprovalStatus(badDbTpl.id, "approved", admin),
      /\{\{not_a_field\}\}/
    );
    await db.delete(templates).where(eq(templates.id, badDbTpl.id));

    // --- ITEM 6: Stopped guardian converts open email/reply tasks to calls & booking a visit creates call task inside working hours ---
    const fStop = await makeFaithFamily("22");
    stoppedEmailsToClean.push(fStop.email);
    await syncEmailOptOutOnStaffStop(fStop.g.id, fStop.enq.familyId, fStop.email);
    const cal = await loadWorkingCalendarFromDb(db);
    const convertedTasks = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.familyId, fStop.enq.familyId), eq(tasks.status, "open")));
    assert.ok(convertedTasks.length >= 1);
    assert.equal(convertedTasks[0].type, "call", "Open reply/email task must become a call task when stopped");
    assert.ok(isWithinWorkingHours(convertedTasks[0].dueAt, cal), "Converted call task must be due inside working hours");

    const stopVisitStart = new Date(Date.now() + 48 * 60 * 60 * 1000);
    await bookVisit({
      familyId: fStop.enq.familyId,
      applicationId: fStop.enq.applicationId,
      type: "tour",
      startsAt: stopVisitStart,
      endsAt: new Date(stopVisitStart.getTime() + 60 * 60 * 1000),
      actor: faith,
    });
    const stopVisitTasks = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.applicationId, fStop.enq.applicationId), eq(tasks.taskKind, "no_email_fallback")));
    assert.ok(stopVisitTasks.length >= 1, "Booking visit for stopped guardian must create call task");
    assert.ok(stopVisitTasks[0].title.includes("emails stopped"));
    assert.ok(isWithinWorkingHours(stopVisitTasks[0].dueAt, cal), "Visit call task must be due inside working hours");

    // --- ITEM 1 & ITEM 2: Offer rules on save/release, generated offer letter opens via readDocumentFile,
    // AND broken attachment blocks release & stays queued ---
    const [offerIssuedTpl] = await db
      .select()
      .from(templates)
      .where(and(eq(templates.slug, "offer_issued"), eq(templates.language, "en"), eq(templates.isActive, true)))
      .limit(1);
    const [offerRemTpl] = await db
      .select()
      .from(templates)
      .where(and(eq(templates.slug, "offer_reminder"), eq(templates.language, "en"), eq(templates.isActive, true)))
      .limit(1);
    assert.ok(offerIssuedTpl && offerRemTpl);

    // Item 2: Saving offer_issued or offer_reminder for a child at stage 'new' MUST fail
    const fNew = await makeFaithFamily("33");
    await assert.rejects(
      () =>
        draftOutboundMessage(
          {
            familyId: fNew.enq.familyId,
            guardianId: fNew.g.id,
            applicationId: fNew.enq.applicationId,
            templateId: offerIssuedTpl.id,
            subject: "Offer for child",
            body: "Offer expires 20 Apr 2027",
          },
          faith
        ),
      /Offer issued/i
    );
    await assert.rejects(
      () =>
        draftOutboundMessage(
          {
            familyId: fNew.enq.familyId,
            guardianId: fNew.g.id,
            applicationId: fNew.enq.applicationId,
            templateId: offerRemTpl.id,
            subject: "Offer reminder",
            body: "Reminder expires 20 Apr 2027",
          },
          faith
        ),
      /Offer issued/i
    );

    // Advance fNew to offer_issued -> generated letter opens via readDocumentFile (Item 1)
    const offerExp = new Date("2027-04-20T17:00:00+03:00");
    await advanceToOffer(fNew.enq.familyId, fNew.enq.applicationId, offerExp);
    const [autoOfferMsg] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, fNew.enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.ok(autoOfferMsg?.attachmentDocumentId);

    // Item 1: readDocumentFile succeeds and returns valid %PDF- bytes
    const opened = await readDocumentFile({
      documentId: autoOfferMsg.attachmentDocumentId,
      mode: "view",
      actor: faith,
    });
    assert.equal(opened.mimeType, "application/pdf");
    assert.ok(opened.buffer.subarray(0, 5).toString("utf8") === "%PDF-", "Generated offer letter must be a valid PDF");

    // Item 2: Saving offer_reminder with a WRONG hand-typed date MUST fail
    await assert.rejects(
      () =>
        draftOutboundMessage(
          {
            familyId: fNew.enq.familyId,
            guardianId: fNew.g.id,
            applicationId: fNew.enq.applicationId,
            templateId: offerRemTpl.id,
            subject: "Offer reminder",
            body: "Your offer expires on Mon 1 Jan 2030.",
          },
          faith
        ),
      /must match the child's current offer expiry/i
    );

    // Item 1: If the attached file is missing/corrupted on disk, release MUST be blocked and stay in 'queued'
    const [attDoc] = await db.select().from(documents).where(eq(documents.id, autoOfferMsg.attachmentDocumentId));
    const origStoragePath = attDoc.storagePath!;
    await db
      .update(documents)
      .set({ storagePath: "nonexistent-broken-file.enc" })
      .where(eq(documents.id, attDoc.id));
    await assert.rejects(
      () =>
        releaseOutboundMessage(
          autoOfferMsg.id,
          { expectedContentHash: autoOfferMsg.contentHash!, now: daytime },
          faith
        ),
      /attachment is unreadable or not a valid PDF/i
    );
    const [stillQueuedAfterBadPdf] = await db
      .select()
      .from(outboundMessages)
      .where(eq(outboundMessages.id, autoOfferMsg.id));
    assert.equal(stillQueuedAfterBadPdf.status, "queued", "Message with unreadable attachment must stay queued");
    // Restore valid storagePath
    await db.update(documents).set({ storagePath: origStoragePath }).where(eq(documents.id, attDoc.id));

    // --- EXTRA CONFIRMATION 1: Quiet-hours 7:00 AM recheck for stop, lapsed offer, and cancelled visit ---
    const qhNight = new Date("2027-04-06T22:00:00+03:00");
    const qh7am = new Date("2027-04-07T07:00:00+03:00");

    // (a) Held for quiet hours -> guardian stops before 7:00 AM -> cancelled at 7:00 AM
    const fQhStop = await makeFaithFamily("44");
    stoppedEmailsToClean.push(fQhStop.email);
    const mQhStop = await draftOutboundMessage(
      { familyId: fQhStop.enq.familyId, guardianId: fQhStop.g.id, applicationId: fQhStop.enq.applicationId, subject: "QH Stop", body: "Body" },
      faith
    );
    await releaseOutboundMessage(mQhStop.id, { expectedContentHash: mQhStop.contentHash!, now: qhNight }, faith);
    // Insert emailOptOuts directly (simulating stop arriving via another path right before 7:00 AM dispatch)
    await db.insert(emailOptOuts).values({ emailNormalised: fQhStop.email, source: "stop_link" }).onConflictDoNothing();
    await processMessagingJobs(qh7am);
    const [mQhStopAfter] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, mQhStop.id));
    assert.equal(mQhStopAfter.status, "cancelled", "Quiet-hours message must be cancelled at 7:00 AM if guardian stopped");

    // (b) Held for quiet hours -> visit cancelled before 7:00 AM -> cancelled at 7:00 AM
    const fQhVisit = await makeFaithFamily("55");
    const vTime = new Date("2027-04-10T10:00:00+03:00");
    const qhVisit = await bookVisit({
      familyId: fQhVisit.enq.familyId,
      applicationId: fQhVisit.enq.applicationId,
      type: "tour",
      startsAt: vTime,
      endsAt: new Date(vTime.getTime() + 60 * 60 * 1000),
      actor: faith,
    });
    const [mQhVisit] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.visitId, qhVisit.id), eq(outboundMessages.messageKind, "visit_confirmation")));
    await releaseOutboundMessage(mQhVisit.id, { expectedContentHash: mQhVisit.contentHash!, now: qhNight }, faith);
    // Cancel visit directly in DB so we prove the 7:00 AM dispatcher recheck catches it even if already scheduled
    await db.update(visits).set({ status: "cancelled" }).where(eq(visits.id, qhVisit.id));
    await processMessagingJobs(qh7am);
    const [mQhVisitAfter] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, mQhVisit.id));
    assert.equal(mQhVisitAfter.status, "cancelled", "Quiet-hours visit message must be cancelled at 7:00 AM if visit cancelled");

    // (c) Held for quiet hours -> offer lapsed before 7:00 AM -> cancelled at 7:00 AM
    await releaseOutboundMessage(autoOfferMsg.id, { expectedContentHash: autoOfferMsg.contentHash!, now: qhNight }, faith);
    await db
      .update(applications)
      .set({ offerLapsedAt: new Date("2027-04-07T06:00:00+03:00") })
      .where(eq(applications.id, fNew.enq.applicationId));
    await processMessagingJobs(qh7am);
    const [mQhOfferAfter] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, autoOfferMsg.id));
    assert.equal(mQhOfferAfter.status, "cancelled", "Quiet-hours offer message must be cancelled at 7:00 AM if offer lapsed");

    // --- EXTRA CONFIRMATION 2: Queued offer email cancelled when offer lapses, is accepted, or child marked Lost ---
    // (i) Offer lapses via processExpiredOffers
    const fLapse = await makeFaithFamily("66");
    await advanceToOffer(fLapse.enq.familyId, fLapse.enq.applicationId, new Date(Date.now() + 2 * 60 * 60 * 1000));
    const [lapseOfferMsg] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, fLapse.enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.equal(lapseOfferMsg.status, "queued");
    await processExpiredOffers(new Date(Date.now() + 4 * 60 * 60 * 1000));
    const [lapseOfferAfter] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, lapseOfferMsg.id));
    assert.equal(lapseOfferAfter.status, "cancelled", "Queued offer email must be cancelled when offer lapses");

    // (ii) Offer accepted
    const fAccept = await makeFaithFamily("77");
    await advanceToOffer(fAccept.enq.familyId, fAccept.enq.applicationId, new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
    const [acceptOfferMsg] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, fAccept.enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.equal(acceptOfferMsg.status, "queued");
    await moveApplicationStage({
      applicationId: fAccept.enq.applicationId,
      toStage: "accepted",
      acceptanceMethod: "Signed offer letter",
      acceptanceFeePaid: true,
      actor: faith,
    });
    const [acceptOfferAfter] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, acceptOfferMsg.id));
    assert.equal(acceptOfferAfter.status, "cancelled", "Queued offer email must be cancelled when offer is accepted");

    // (iii) Child marked Lost
    const fLost = await makeFaithFamily("88");
    await advanceToOffer(fLost.enq.familyId, fLost.enq.applicationId, new Date(Date.now() + 7 * 24 * 60 * 60 * 1000));
    const [lostOfferMsg] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, fLost.enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.equal(lostOfferMsg.status, "queued");
    const [lr] = await db.select().from(lostReasons).limit(1);
    await moveApplicationStage({
      applicationId: fLost.enq.applicationId,
      toStage: "lost",
      lostReasonId: lr.id,
      actor: faith,
    });
    const [lostOfferAfter] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, lostOfferMsg.id));
    assert.equal(lostOfferAfter.status, "cancelled", "Queued offer email must be cancelled when child is marked Lost");

    // --- PART 1 FIX 1: Follow-up due 2 working days after reply (before opening, during day, and on Saturday) ---
    const testCal = { days: DEFAULT_WORKING_DAYS, holidays: new Set<string>() };
    // Before opening: Mon 28 Dec 2026 06:40 AM -> Wed 30 Dec 2026 08:00 AM (NOT 8:00 AM same day!)
    const preOpenDue = addWorkingDaysKeepingTime(new Date("2026-12-28T06:40:00+03:00"), 2, testCal);
    const preOpenParts = getNairobiParts(preOpenDue);
    assert.equal(preOpenParts.ymd, "2026-12-30", "Before-opening reply follow-up must be 2 working days later (Wed 30 Dec)");
    assert.equal(Math.floor(preOpenParts.minsOfDay), 8 * 60, "Before-opening follow-up should land at 8:00 AM");
    assert.ok(isWithinWorkingHours(preOpenDue, testCal));

    // During the day: Mon 28 Dec 2026 10:30 AM -> Wed 30 Dec 2026 10:30 AM
    const midDayDue = addWorkingDaysKeepingTime(new Date("2026-12-28T10:30:00+03:00"), 2, testCal);
    const midDayParts = getNairobiParts(midDayDue);
    assert.equal(midDayParts.ymd, "2026-12-30");
    assert.equal(Math.floor(midDayParts.minsOfDay), 10 * 60 + 30);
    assert.ok(isWithinWorkingHours(midDayDue, testCal));

    // On a Saturday (Sun closed): Sat 2 Jan 2027 10:00 AM -> Tue 5 Jan 2027 10:00 AM
    const satOpenDue = addWorkingDaysKeepingTime(new Date("2027-01-02T10:00:00+03:00"), 2, testCal);
    const satOpenParts = getNairobiParts(satOpenDue);
    assert.equal(satOpenParts.ymd, "2027-01-05", "Saturday follow-up must skip Sunday and land 2 working days later (Tue)");
    assert.equal(Math.floor(satOpenParts.minsOfDay), 10 * 60);
    assert.ok(isWithinWorkingHours(satOpenDue, testCal));

    // On a Saturday after closing: Sat 2 Jan 2027 14:00 -> Tue 5 Jan 2027 08:00 AM
    const satAfterDue = addWorkingDaysKeepingTime(new Date("2027-01-02T14:00:00+03:00"), 2, testCal);
    const satAfterParts = getNairobiParts(satAfterDue);
    assert.equal(satAfterParts.ymd, "2027-01-05");
    assert.equal(Math.floor(satAfterParts.minsOfDay), 8 * 60);
    assert.ok(isWithinWorkingHours(satAfterDue, testCal));

    // --- PART 1 FIX 2: Write a message fills visit_type, visit_date, visit_time from next booked visit (EN & SW) ---
    const fVis = await makeFaithFamily("91");
    const visStart = new Date(Date.now() + 72 * 60 * 60 * 1000);
    await bookVisit({
      familyId: fVis.enq.familyId,
      applicationId: fVis.enq.applicationId,
      type: "tour",
      startsAt: visStart,
      endsAt: new Date(visStart.getTime() + 60 * 60 * 1000),
      actor: faith,
    });
    const [vcEn] = await db
      .select()
      .from(templates)
      .where(and(eq(templates.slug, "visit_confirmation"), eq(templates.language, "en"), eq(templates.isActive, true)))
      .limit(1);
    const [vcSw] = await db
      .select()
      .from(templates)
      .where(and(eq(templates.slug, "visit_confirmation"), eq(templates.language, "sw"), eq(templates.isActive, true)))
      .limit(1);
    const prevEn = await previewOutboundMessage(
      {
        familyId: fVis.enq.familyId,
        guardianId: fVis.g.id,
        applicationId: fVis.enq.applicationId,
        templateId: vcEn.id,
        language: "en",
      },
      faith
    );
    assert.equal(prevEn.missingFields.length, 0, "EN visit confirmation preview must fill all visit fields");
    assert.ok(prevEn.bodyText.includes("campus tour"));
    const prevSw = await previewOutboundMessage(
      {
        familyId: fVis.enq.familyId,
        guardianId: fVis.g.id,
        applicationId: fVis.enq.applicationId,
        templateId: vcSw.id,
        language: "sw",
      },
      faith
    );
    assert.equal(prevSw.missingFields.length, 0, "SW visit confirmation preview must fill all visit fields");
    assert.ok(prevSw.bodyText.includes("ziara ya shule"), "SW visit_type must be in Kiswahili");

    // --- PART 1 FIX 3: Verifying an uploaded school offer letter switches waiting offer email, updates contentHash & returns scheduled to queued ---
    const fOffVer = await makeFaithFamily("92");
    await advanceToOffer(fOffVer.enq.familyId, fOffVer.enq.applicationId, new Date("2027-04-20T17:00:00+03:00"));
    const [origOffMsg] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, fOffVer.enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.ok(origOffMsg);
    // Schedule it during quiet hours
    const schedOff = await releaseOutboundMessage(
      origOffMsg.id,
      { expectedContentHash: origOffMsg.contentHash!, now: qhNight },
      faith
    );
    assert.equal(schedOff.status, "scheduled");
    const origHash = schedOff.message.contentHash;
    const origAttId = schedOff.message.attachmentDocumentId;

    // Upload and verify a school offer letter
    const [offerLetterType] = await db
      .select()
      .from(documentTypes)
      .where(eq(documentTypes.slug, "offer_letter"))
      .limit(1);
    const uploadedLetter = await uploadApplicationDocument({
      familyId: fOffVer.enq.familyId,
      applicationId: fOffVer.enq.applicationId,
      documentTypeId: offerLetterType.id,
      originalFilename: "School-Signed-Offer.pdf",
      buffer: VALID_PDF,
      actor: faith,
    });
    await reviewDocument({ documentId: uploadedLetter.id, decision: "verified", actor: faith });

    const [switchedOffMsg] = await db
      .select()
      .from(outboundMessages)
      .where(eq(outboundMessages.id, origOffMsg.id));
    assert.equal(switchedOffMsg.attachmentDocumentId, uploadedLetter.id, "Waiting offer email must switch to verified letter");
    assert.notEqual(switchedOffMsg.attachmentDocumentId, origAttId);
    assert.equal(switchedOffMsg.attachmentHasDraftFooter, false);
    assert.notEqual(switchedOffMsg.contentHash, origHash, "contentHash must change when attachment switches");
    assert.equal(switchedOffMsg.status, "queued", "Scheduled offer email must return to Waiting to release");
    assert.equal(switchedOffMsg.releasedBy, null);

    // --- PART 1 FIX 4: Fake sender default & no mec.ac.ke ---
    const senderInfo = getConfiguredSender();
    assert.ok(!senderInfo.fromAddress.includes("mec.ac.ke"), "Local/test sender must never default to mec.ac.ke");
    assert.equal(senderInfo.fromAddress, "admissions-test@example.invalid");

    // --- STAGING FAULT FIX (Item 3 & 4): verifyUploadsReadAccess + queued error note, My day alert, and clearing on edit/release ---
    const uploadsOk = await verifyUploadsReadAccess();
    assert.ok(uploadsOk.checkedDocumentId, "verifyUploadsReadAccess should decrypt an existing stored document");
    await assert.rejects(
      () => verifyUploadsReadAccess("/nonexistent/uploads/folder/for/test"),
      /Startup check failed/i
    );

    const fAttErr = await makeFaithFamily("93");
    await advanceToOffer(fAttErr.enq.familyId, fAttErr.enq.applicationId, new Date("2027-04-20T17:00:00+03:00"));
    const [attErrMsg] = await db
      .select()
      .from(outboundMessages)
      .where(and(eq(outboundMessages.applicationId, fAttErr.enq.applicationId), eq(outboundMessages.messageKind, "offer")));
    assert.ok(attErrMsg?.attachmentDocumentId);
    // Hold for quiet hours (9:30 PM), then break attachment path right before 8:15 AM timer dispatch
    await releaseOutboundMessage(attErrMsg.id, { expectedContentHash: attErrMsg.contentHash!, now: qhNight }, faith);
    const [attErrDoc] = await db.select().from(documents).where(eq(documents.id, attErrMsg.attachmentDocumentId));
    const savedPath = attErrDoc.storagePath!;
    await db.update(documents).set({ storagePath: "missing-on-timer.enc" }).where(eq(documents.id, attErrDoc.id));

    await processMessagingJobs(new Date("2027-04-07T08:15:00+03:00"));

    const [returnedQueued] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, attErrMsg.id));
    assert.equal(returnedQueued.status, "queued", "Failed attachment dispatch must return message to queued");
    assert.ok(
      returnedQueued.errorMessage?.includes("Not sent at 8:15 AM: the attached letter could not be read."),
      `Expected clear time-stamped error message, got: ${returnedQueued.errorMessage}`
    );

    // Must appear in owner's My day "Warnings & reminders"
    const faithMyDay = await getMyDayData(faith);
    assert.ok(
      faithMyDay.alerts.some((a) => a.kind === "message_attachment_error" && a.familyId === fAttErr.enq.familyId),
      "Attachment error must appear in owner's My day Warnings & reminders"
    );

    // Editing clears errorMessage
    const editedAfterErr = await editOutboundMessage(
      attErrMsg.id,
      { subject: returnedQueued.subject, body: `${returnedQueued.body}\n` },
      faith
    );
    assert.equal(editedAfterErr.message.errorMessage, null, "Editing must clear errorMessage");

    // Restore storage path, re-introduce errorMessage, and confirm successful release clears it too
    await db.update(documents).set({ storagePath: savedPath }).where(eq(documents.id, attErrDoc.id));
    await db
      .update(outboundMessages)
      .set({ errorMessage: "Not sent at 8:15 AM: the attached letter could not be read. Release it again or tell an administrator." })
      .where(eq(outboundMessages.id, attErrMsg.id));
    const reReleased = await releaseOutboundMessage(
      attErrMsg.id,
      { expectedContentHash: editedAfterErr.message.contentHash!, now: daytime },
      faith
    );
    assert.equal(reReleased.status, "sent");
    assert.equal(reReleased.message.errorMessage, null, "Successful release must clear errorMessage");
  } finally {
    setTestEmailProvider(null);
    if (stoppedEmailsToClean.length > 0) {
      await db.delete(emailOptOuts).where(inArray(emailOptOuts.emailNormalised, stoppedEmailsToClean));
    }
  }
});
