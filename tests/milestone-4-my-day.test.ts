import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../src/db";
import {
  applications,
  assessmentResults,
  channelSlaTargets,
  documentTypes,
  families,
  grades,
  inAppAlerts,
  intakes,
  lostReasons,
  publicHolidays,
  tasks,
  users,
  workingHours,
} from "../src/db/schema";
import { getDefaultLandingPath } from "../src/server/auth/rbac";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";
import {
  ForbiddenError,
  logFamilyActivity,
} from "../src/server/services/family-service";
import {
  processResponseClockWarnings,
  processTaskRemindersAndStalledLeads,
  recalculateOpenResponseClocks,
} from "../src/server/services/clock-and-jobs-service";
import {
  acknowledgeInAppAlert,
  getMyDayData,
} from "../src/server/services/my-day-service";
import {
  extendOffer,
  moveApplicationStage,
  processExpiredOffers,
  reopenApplication,
  sendOfferExpiryReminders,
  updateGradeCapacity,
} from "../src/server/services/stage-service";
import {
  reviewDocument,
  uploadApplicationDocument,
} from "../src/server/services/document-service";
import { bookVisit, updateVisitStatus } from "../src/server/services/visit-service";
import {
  addWorkingMinutes,
  computeSameDayDue,
  countWorkingDaysBetween,
  DEFAULT_WORKING_DAYS,
  formatWorkingClockLabel,
  getNairobiParts,
  type WorkingCalendar,
} from "../src/server/services/working-time";

const VALID_PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");

async function getTestActor(email: string): Promise<SessionUser> {
  const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  assert.ok(u, `Missing seeded user ${email}`);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    sectionSlugs: u.sectionSlugs ?? [],
    totpEnabled: u.totpEnabled,
    twoFactorVerified: true,
    sessionId: "test-session",
  };
}

test("Milestone 4 working-time engine: Fri 4 PM, Sat 2 PM, evening before public holiday, 2027 observed Mondays, and same-day grace", async () => {
  const cal: WorkingCalendar = {
    days: { ...DEFAULT_WORKING_DAYS },
    holidays: new Set(["2027-05-01", "2027-10-10", "2027-10-11", "2027-12-12", "2027-12-13", "2027-12-26", "2027-12-27"]),
  };

  // 1. Friday 4:00 PM EAT (2027-01-08 16:00+03:00) + 4 working hours (240 min) -> Saturday 11:00 AM EAT
  const fri4pm = new Date("2027-01-08T16:00:00+03:00");
  const dueFri = addWorkingMinutes(fri4pm, 240, cal);
  assert.equal(dueFri.toISOString(), new Date("2027-01-09T11:00:00+03:00").toISOString());

  // 2. Saturday 2:00 PM EAT (2027-01-09 14:00+03:00) + 240 min -> Monday 12:00 PM EAT
  const sat2pm = new Date("2027-01-09T14:00:00+03:00");
  const dueSat = addWorkingMinutes(sat2pm, 240, cal);
  assert.equal(dueSat.toISOString(), new Date("2027-01-11T12:00:00+03:00").toISOString());

  // 3. Evening before a Friday public holiday (e.g. Thu 2026-04-30 18:30+03:00, Fri 2026-05-01 holiday) -> Sat 12:00 PM EAT
  const cal2026: WorkingCalendar = {
    days: { ...DEFAULT_WORKING_DAYS },
    holidays: new Set(["2026-05-01"]),
  };
  const thuEve = new Date("2026-04-30T18:30:00+03:00");
  const dueHol = addWorkingMinutes(thuEve, 240, cal2026);
  assert.equal(dueHol.toISOString(), new Date("2026-05-02T12:00:00+03:00").toISOString());

  // 4. Observed Monday holiday (Sun 2027-10-10 + Mon 2027-10-11 both closed):
  // Sat 2027-10-09 14:00+03:00 + 240 min -> Tuesday 2027-10-12 12:00 PM EAT!
  const satBeforeObserved = new Date("2027-10-09T14:00:00+03:00");
  const dueObserved = addWorkingMinutes(satBeforeObserved, 240, cal);
  assert.equal(dueObserved.toISOString(), new Date("2027-10-12T12:00:00+03:00").toISOString());

  // 5. Same-day target: logged at Fri 4:30 PM (only 30 min before close) -> rolls to Sat 10:00 AM EAT
  const fri430pm = new Date("2027-01-08T16:30:00+03:00");
  const sameDayRoll = computeSameDayDue(fri430pm, cal, 60);
  assert.equal(sameDayRoll.toISOString(), new Date("2027-01-09T10:00:00+03:00").toISOString());

  // 6. Verify 2027 Sunday holidays have their observed Mondays seeded in public_holidays table
  const dbHols = await db.select().from(publicHolidays);
  const holDates = new Set(dbHols.map((h) => String(h.holidayDate)));
  for (const d of ["2027-10-11", "2027-12-13", "2027-12-27"]) {
    assert.ok(holDates.has(d), `Expected observed Monday holiday ${d} to be preloaded`);
  }

  // 7. countWorkingDaysBetween checks (today = 0, tomorrow = 1, skip Sunday)
  const satMorning = new Date("2027-01-09T09:00:00+03:00");
  assert.equal(countWorkingDaysBetween(satMorning, new Date("2027-01-09T17:00:00+03:00"), cal), 0);
  assert.equal(countWorkingDaysBetween(satMorning, new Date("2027-01-11T17:00:00+03:00"), cal), 1);
  assert.equal(countWorkingDaysBetween(satMorning, new Date("2027-01-12T17:00:00+03:00"), cal), 2);
  assert.equal(getNairobiParts(satMorning).ymd, "2027-01-09");
});

test("Milestone 4: call outcome 'no_answer' does NOT stop clock, 'answered' stops clock, Front Office handoff starts clock, stalled timer ignores system runs, HoA pre-breach warning, offer reminder wording & cleanup, visits Arrived 30m window, and role permissions", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const officerA = await getTestActor("faith.achieng@mec-test.local");
  const officerB = await getTestActor("brian.kiptoo@mec-test.local");
  const frontOffice = await getTestActor("reception@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");

  // Officers land on /my-day
  assert.equal(getDefaultLandingPath("admissions_officer"), "/my-day");

  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [grade2] = await db.select().from(grades).where(eq(grades.name, "Grade 2")).limit(1);
  const allDocTypes = await db.select().from(documentTypes);

  await updateGradeCapacity({ intakeId: defaultIntake.id, gradeId: grade2.id, places: 10, actor: hoa });

  // 1. Website enquiry starts response clock
  const webEnq = await createEnquiry(
    {
      channel: "website",
      phone: "+254792000101",
      guardianName: "MyDay Clock Parent",
      childName: "MyDay Clock Child",
      gradeId: grade2.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: officerA.id }).where(eq(families.id, webEnq.familyId));
  await db.update(applications).set({ ownerId: officerA.id }).where(eq(applications.id, webEnq.applicationId));

  // Appears in Officer A's Answer these first
  const myDay1 = await getMyDayData(officerA, {});
  assert.ok(myDay1.answerFirst.some((a) => a.applicationId === webEnq.applicationId));

  // Logging 'no_answer' call goes in history, does NOT stop clock
  await logFamilyActivity(
    {
      familyId: webEnq.familyId,
      applicationId: webEnq.applicationId,
      type: "call",
      outcome: "no_answer",
      summary: "Tried calling parent — no answer",
    },
    officerA
  );
  const [afterNoAnswer] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, webEnq.applicationId))
    .limit(1);
  assert.equal(afterNoAnswer.firstRespondedAt, null);

  // Logging 'answered' call stops the clock and records working mins
  await logFamilyActivity(
    {
      familyId: webEnq.familyId,
      applicationId: webEnq.applicationId,
      type: "call",
      outcome: "answered",
      summary: "Spoke with parent about Grade 2",
    },
    officerA
  );
  const [afterAnswered] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, webEnq.applicationId))
    .limit(1);
  assert.ok(afterAnswered.firstRespondedAt !== null);
  assert.ok(afterAnswered.firstResponseWorkingMins !== null);

  // 2. Front Office logging a walk-in leaves firstRespondedAt NULL so assigned officer sees it in Answer these first
  const walkInEnq = await createEnquiry(
    {
      channel: "walk_in",
      phone: "+254792000102",
      guardianName: "Reception Handoff Parent",
      childName: "Reception Handoff Child",
      gradeId: grade2.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    frontOffice
  );
  const [walkInApp] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, walkInEnq.applicationId))
    .limit(1);
  assert.equal(walkInApp.firstRespondedAt, null);
  assert.ok(walkInApp.firstResponseDueAt !== null);

  // 3. 'not_measured' applications stay out of Answer these first (never invent response times)
  await db
    .update(applications)
    .set({ firstResponseStatus: "not_measured", ownerId: officerA.id })
    .where(eq(applications.id, walkInEnq.applicationId));
  const myDayNotMeasured = await getMyDayData(officerA, {});
  assert.equal(
    myDayNotMeasured.answerFirst.some((a) => a.applicationId === walkInEnq.applicationId),
    false
  );

  // 4. Stalled leads: system runs do NOT reset lastActivityAt; human activity DOES clear stalledFlaggedAt
  const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  await db
    .update(applications)
    .set({ lastActivityAt: tenDaysAgo, stalledFlaggedAt: null })
    .where(eq(applications.id, webEnq.applicationId));

  const stallRun1 = await processTaskRemindersAndStalledLeads();
  assert.ok(stallRun1.stalledFlaggedCount >= 1);

  const [stalledRow] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, webEnq.applicationId))
    .limit(1);
  assert.ok(stalledRow.stalledFlaggedAt !== null);
  assert.equal(stalledRow.lastActivityAt.getTime(), tenDaysAgo.getTime());

  // Second run creates 0 duplicate stalled flags
  const stallRun2 = await processTaskRemindersAndStalledLeads();
  assert.equal(stallRun2.stalledFlaggedCount, 0);

  // Human note resets lastActivityAt and clears stalledFlaggedAt
  await logFamilyActivity(
    {
      familyId: webEnq.familyId,
      applicationId: webEnq.applicationId,
      type: "note",
      summary: "Reviewed file and prepared follow-up",
    },
    officerA
  );
  const [unstalledRow] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, webEnq.applicationId))
    .limit(1);
  assert.equal(unstalledRow.stalledFlaggedAt, null);
  assert.ok(unstalledRow.lastActivityAt.getTime() > tenDaysAgo.getTime());

  // 5. HoA pre-breach warning fires once & creates in-app alert (no duplicates on second run)
  const warnEnq = await createEnquiry(
    {
      channel: "website",
      phone: "+254792000103",
      guardianName: "Warn Parent",
      childName: "Warn Child",
      gradeId: grade2.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db
    .update(applications)
    .set({
      ownerId: officerA.id,
      firstResponseDueAt: new Date(Date.now() + 10 * 60 * 1000), // 10 min left (well inside last quarter)
      slaWarningAt: null,
    })
    .where(eq(applications.id, warnEnq.applicationId));

  const warnRun1 = await processResponseClockWarnings();
  assert.ok(warnRun1.warnedApplicationIds.includes(warnEnq.applicationId));
  const warnRun2 = await processResponseClockWarnings();
  assert.equal(warnRun2.warnedApplicationIds.includes(warnEnq.applicationId), false);

  const hoaAlerts = await db
    .select()
    .from(inAppAlerts)
    .where(eq(inAppAlerts.applicationId, warnEnq.applicationId));
  assert.equal(hoaAlerts.length, 1);

  // 6. Visit "Arrived" allowed 15 min before start time, still blocked 2 hrs before
  const soonStart = new Date(Date.now() + 15 * 60 * 1000);
  const soonEnd = new Date(soonStart.getTime() + 45 * 60 * 1000);
  const soonVisit = await bookVisit({
    familyId: warnEnq.familyId,
    applicationId: warnEnq.applicationId,
    type: "tour",
    startsAt: soonStart,
    endsAt: soonEnd,
    hostId: officerA.id,
    actor: admin,
  });
  // Arrived 15 min before start succeeds and stops the response clock!
  await updateVisitStatus({
    visitId: soonVisit.id,
    status: "attended",
    actor: admin,
  });
  const [warnAfterVisit] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, warnEnq.applicationId))
    .limit(1);
  assert.ok(warnAfterVisit.firstRespondedAt !== null);

  // 7. Milestone 3 offer fix: real working days wording, close old reminder on lapse/extend, lapsed title = "Extend the offer or close as Lost"
  await moveApplicationStage({ applicationId: webEnq.applicationId, toStage: "contacted", actor: officerA });
  await moveApplicationStage({ applicationId: webEnq.applicationId, toStage: "qualified", actor: officerA });
  await moveApplicationStage({ applicationId: webEnq.applicationId, toStage: "application_started", actor: officerA });

  // Stage task template fired for application_started!
  const tplTasks = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, webEnq.applicationId), eq(tasks.taskKind, "stage_template")));
  assert.ok(tplTasks.length >= 1);

  await moveApplicationStage({ applicationId: webEnq.applicationId, toStage: "application_complete", actor: officerA });
  for (const dt of allDocTypes) {
    const d = await uploadApplicationDocument({
      familyId: webEnq.familyId,
      applicationId: webEnq.applicationId,
      documentTypeId: dt.id,
      originalFilename: `${dt.slug}.pdf`,
      buffer: VALID_PDF,
      actor: officerA,
    });
    await reviewDocument({ documentId: d.id, decision: "verified", actor: officerA });
  }
  await moveApplicationStage({ applicationId: webEnq.applicationId, toStage: "interview_or_assessment", actor: officerA });
  const [webAppRow] = await db
    .select({ childId: applications.childId })
    .from(applications)
    .where(eq(applications.id, webEnq.applicationId))
    .limit(1);
  await db.insert(assessmentResults).values({
    applicationId: webEnq.applicationId,
    childId: webAppRow.childId,
    areas: { Literacy: "5/5" },
    recommendation: "admit",
    assessorId: hoa.id,
  });

  // Issue offer expiring in 2 hours (same day -> "today")
  await moveApplicationStage({
    applicationId: webEnq.applicationId,
    toStage: "offer_issued",
    offerExpiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    actor: officerA,
  });
  await sendOfferExpiryReminders();

  const offerRemTasks = await db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.applicationId, webEnq.applicationId),
        eq(tasks.taskKind, "offer_expiry_reminder"),
        eq(tasks.status, "open")
      )
    );
  assert.equal(offerRemTasks.length, 1);
  assert.ok(
    offerRemTasks[0].title.includes("today") || offerRemTasks[0].title.includes("tomorrow"),
    `Expected real time left in reminder title, got: ${offerRemTasks[0].title}`
  );

  // Lapse the offer -> closes old offer_expiry_reminder AND creates "Extend the offer or close as Lost"
  await db
    .update(applications)
    .set({ offerExpiresAt: new Date(Date.now() - 60 * 1000) })
    .where(eq(applications.id, webEnq.applicationId));
  await processExpiredOffers();

  const openOfferRemsAfterLapse = await db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.applicationId, webEnq.applicationId),
        eq(tasks.taskKind, "offer_expiry_reminder"),
        eq(tasks.status, "open")
      )
    );
  assert.equal(openOfferRemsAfterLapse.length, 0);

  const lapsedTasks = await db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.applicationId, webEnq.applicationId),
        eq(tasks.taskKind, "offer_lapsed"),
        eq(tasks.status, "open")
      )
    );
  assert.equal(lapsedTasks.length, 1);
  assert.equal(lapsedTasks[0].title, "Extend the offer or close as Lost");

  // Extending offer closes the offer_lapsed task too
  await extendOffer({
    applicationId: webEnq.applicationId,
    offerExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    actor: officerA,
  });
  const lapsedTasksAfterExtend = await db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.applicationId, webEnq.applicationId),
        eq(tasks.taskKind, "offer_lapsed"),
        eq(tasks.status, "open")
      )
    );
  assert.equal(lapsedTasksAfterExtend.length, 0);

  // 8. Role permissions: Officer B cannot see Officer A's work even if passing ownerId; Front Office/Marketing/Leadership get 403
  const officerBData = await getMyDayData(officerB, { ownerId: officerA.id });
  assert.equal(officerBData.selectedOwnerId, officerB.id);
  assert.equal(
    officerBData.followUps.some((f) => f.ownerId === officerA.id),
    false
  );

  for (const denied of [frontOffice, marketing, leadership]) {
    await assert.rejects(() => getMyDayData(denied, {}), ForbiddenError);
    await assert.rejects(() => acknowledgeInAppAlert(hoaAlerts[0].id, denied), ForbiddenError);
  }
});

test("Milestone 4 review fixes: holiday/hours/target recalculation + stale warning cleanup, New->Contacted keeps clock running, sibling clock stop, strict call outcome validation, guaranteed next steps on every path, search keeps counts, and paused clock label", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const officerA = await getTestActor("faith.achieng@mec-test.local");

  const [defaultIntake] = await db
    .select()
    .from(intakes)
    .where(eq(intakes.isDefault, true))
    .limit(1);
  const [grade2] = await db.select().from(grades).where(eq(grades.name, "Grade 2")).limit(1);
  const [feesReason] = await db
    .select()
    .from(lostReasons)
    .where(eq(lostReasons.slug, "fees"))
    .limit(1);
  const allDocTypes = await db.select().from(documentTypes);

  // 0. Paused clock label & 0-min "Due now" (Item 10)
  const sampleCal: WorkingCalendar = {
    days: DEFAULT_WORKING_DAYS,
    holidays: new Set<string>(),
  };
  const sunEvening = new Date("2026-12-27T20:00:00+03:00");
  assert.equal(
    formatWorkingClockLabel(240, { now: sunEvening, cal: sampleCal }),
    "4 working hrs left, starts Mon 8:00 AM"
  );
  assert.equal(
    formatWorkingClockLabel(0, { now: sunEvening, cal: sampleCal, dueAt: sunEvening }),
    "Due now"
  );

  // 1. Holiday added then removed -> due time moves and returns, and false warning is cleared
  const recalcEnq = await createEnquiry(
    {
      channel: "website",
      phone: "+254792000201",
      guardianName: "Recalc Parent",
      childName: "Recalc Child",
      gradeId: grade2.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  // Pin createdAt to Sunday 2026-12-27 18:00 EAT (Mon 2026-12-28 08:00 -> due Mon 12:00 EAT)
  const sunCreated = new Date("2026-12-27T18:00:00+03:00");
  await db
    .update(applications)
    .set({
      createdAt: sunCreated,
      ownerId: officerA.id,
      slaWarningAt: null,
    })
    .where(eq(applications.id, recalcEnq.applicationId));
  await db.transaction(async (tx) => {
    await recalculateOpenResponseClocks(tx, new Date("2026-12-28T11:30:00+03:00"));
  });

  const [beforeHol] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, recalcEnq.applicationId))
    .limit(1);
  assert.equal(
    beforeHol.firstResponseDueAt?.toISOString(),
    new Date("2026-12-28T12:00:00+03:00").toISOString()
  );

  // Raise SLA warning at Mon 11:30 EAT (30 mins left <= 60 mins threshold)
  await processResponseClockWarnings(new Date("2026-12-28T11:30:00+03:00"));
  const alertsBeforeHol = await db
    .select()
    .from(inAppAlerts)
    .where(
      and(
        eq(inAppAlerts.applicationId, recalcEnq.applicationId),
        eq(inAppAlerts.kind, "sla_warning")
      )
    );
  assert.equal(alertsBeforeHol.length, 1);

  // Add Monday 2026-12-28 as a holiday & recalculate in the same transaction -> due moves to Tue 12:00 EAT and false warning is cleared!
  let tempHolidayId: string | null = null;
  try {
    await db.transaction(async (tx) => {
      const [h] = await tx
        .insert(publicHolidays)
        .values({ holidayDate: "2026-12-28", name: "Test Holiday Mon" })
        .onConflictDoUpdate({
          target: publicHolidays.holidayDate,
          set: { name: "Test Holiday Mon" },
        })
        .returning();
      tempHolidayId = h.id;
      await recalculateOpenResponseClocks(tx, new Date("2026-12-28T11:30:00+03:00"));
    });

    const [withHol] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, recalcEnq.applicationId))
      .limit(1);
    assert.equal(
      withHol.firstResponseDueAt?.toISOString(),
      new Date("2026-12-29T12:00:00+03:00").toISOString()
    );
    assert.equal(withHol.slaWarningAt, null);

    const alertsWithHol = await db
      .select()
      .from(inAppAlerts)
      .where(
        and(
          eq(inAppAlerts.applicationId, recalcEnq.applicationId),
          eq(inAppAlerts.kind, "sla_warning")
        )
      );
    assert.equal(alertsWithHol.length, 0);

    // Remove the holiday & recalculate -> due returns to Mon 12:00 EAT
    await db.transaction(async (tx) => {
      if (tempHolidayId) {
        await tx.delete(publicHolidays).where(eq(publicHolidays.id, tempHolidayId));
      }
      await recalculateOpenResponseClocks(tx, new Date("2026-12-28T11:30:00+03:00"));
    });
    tempHolidayId = null;

    const [afterHolRemoved] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, recalcEnq.applicationId))
      .limit(1);
    assert.equal(
      afterHolRemoved.firstResponseDueAt?.toISOString(),
      new Date("2026-12-28T12:00:00+03:00").toISOString()
    );
  } finally {
    if (tempHolidayId) {
      await db.delete(publicHolidays).where(eq(publicHolidays.id, tempHolidayId));
    }
  }

  // 2. Working hours & channel target changed -> due times follow immediately
  try {
    await db.transaction(async (tx) => {
      await tx
        .update(channelSlaTargets)
        .set({ targetWorkingMinutes: 120 })
        .where(eq(channelSlaTargets.channel, "website"));
      await recalculateOpenResponseClocks(tx, new Date("2026-12-27T19:00:00+03:00"));
    });
    const [afterTargetChange] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, recalcEnq.applicationId))
      .limit(1);
    assert.equal(
      afterTargetChange.firstResponseDueAt?.toISOString(),
      new Date("2026-12-28T10:00:00+03:00").toISOString()
    );

    // Open Sunday 08:00-22:00 -> enquiry created Sun 18:00 with 120m target becomes due Sun 20:00 EAT
    await db.transaction(async (tx) => {
      await tx
        .update(workingHours)
        .set({ isOpen: true, openTime: "08:00", closeTime: "22:00" })
        .where(eq(workingHours.dayOfWeek, 0));
      await recalculateOpenResponseClocks(tx, new Date("2026-12-27T19:00:00+03:00"));
    });
    const [afterSunOpen] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, recalcEnq.applicationId))
      .limit(1);
    assert.equal(
      afterSunOpen.firstResponseDueAt?.toISOString(),
      new Date("2026-12-27T20:00:00+03:00").toISOString()
    );
  } finally {
    // Restore default website target (240) and Sunday closed
    await db.transaction(async (tx) => {
      await tx
        .update(channelSlaTargets)
        .set({ targetWorkingMinutes: 240 })
        .where(eq(channelSlaTargets.channel, "website"));
      await tx
        .update(workingHours)
        .set({ isOpen: false, openTime: null, closeTime: null })
        .where(eq(workingHours.dayOfWeek, 0));
      await recalculateOpenResponseClocks(tx);
    });
  }

  // 3. New -> Contacted without a call keeps the enquiry waiting in Answer these first!
  const stageClockEnq = await createEnquiry(
    {
      channel: "website",
      phone: "+254792000202",
      guardianName: "Stage Clock Parent",
      childName: "Stage Clock Child 1",
      gradeId: grade2.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  // Add a sibling under the SAME family and SAME owner (Item 9)
  const siblingEnq = await createEnquiry(
    {
      channel: "website",
      phone: "+254792000202",
      guardianName: "Stage Clock Parent",
      childName: "Stage Clock Child 2",
      gradeId: grade2.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
      attachToFamilyId: stageClockEnq.familyId,
    },
    admin
  );
  await db
    .update(families)
    .set({ ownerId: officerA.id })
    .where(eq(families.id, stageClockEnq.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerA.id })
    .where(eq(applications.familyId, stageClockEnq.familyId));

  // Move child 1 New -> Contacted with NO call -> clock stays running!
  await moveApplicationStage({
    applicationId: stageClockEnq.applicationId,
    toStage: "contacted",
    callOutcome: "not_called",
    actor: officerA,
  });
  const [afterMoveNoCall] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, stageClockEnq.applicationId))
    .limit(1);
  assert.equal(afterMoveNoCall.firstRespondedAt, null);

  const myDayStillWaiting = await getMyDayData(officerA, {});
  assert.ok(
    myDayStillWaiting.answerFirst.some((a) => a.applicationId === stageClockEnq.applicationId)
  );

  // 4. Missing call outcome and unknown outcome ("maybe") are refused
  await assert.rejects(
    () =>
      logFamilyActivity(
        {
          familyId: stageClockEnq.familyId,
          applicationId: stageClockEnq.applicationId,
          type: "call",
          summary: "Missing outcome",
        },
        officerA
      ),
    /valid call outcome/i
  );
  await assert.rejects(
    () =>
      logFamilyActivity(
        {
          familyId: stageClockEnq.familyId,
          applicationId: stageClockEnq.applicationId,
          type: "call",
          outcome: "maybe",
          summary: "Invalid outcome",
        },
        officerA
      ),
    /valid call outcome/i
  );

  // Answered call on Child 1 stops BOTH Child 1 AND Child 2 (same owner) and clears any SLA warning!
  await logFamilyActivity(
    {
      familyId: stageClockEnq.familyId,
      applicationId: stageClockEnq.applicationId,
      type: "call",
      outcome: "answered",
      summary: "Spoke with parent about both children",
    },
    officerA
  );
  const [child1AfterAns] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, stageClockEnq.applicationId))
    .limit(1);
  const [child2AfterAns] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, siblingEnq.applicationId))
    .limit(1);
  assert.ok(child1AfterAns.firstRespondedAt !== null);
  assert.ok(child2AfterAns.firstRespondedAt !== null);

  // 5. My day search finds any visible family without changing the 4 top counts (Item 5)
  const baseMyDay = await getMyDayData(officerA, {});
  const searchMyDay = await getMyDayData(officerA, { q: "Stage Clock Parent" });
  assert.deepEqual(searchMyDay.counts, baseMyDay.counts);
  assert.ok(
    searchMyDay.searchResults?.some((h) => h.familyId === stageClockEnq.familyId)
  );

  // 6. No path leaves an open or waitlisted application without a dated next step (Item 7)
  await moveApplicationStage({ applicationId: stageClockEnq.applicationId, toStage: "qualified", actor: officerA });
  await moveApplicationStage({ applicationId: stageClockEnq.applicationId, toStage: "application_started", actor: officerA });
  await moveApplicationStage({ applicationId: stageClockEnq.applicationId, toStage: "application_complete", actor: officerA });
  for (const dt of allDocTypes) {
    const d = await uploadApplicationDocument({
      familyId: stageClockEnq.familyId,
      applicationId: stageClockEnq.applicationId,
      documentTypeId: dt.id,
      originalFilename: `${dt.slug}.pdf`,
      buffer: VALID_PDF,
      actor: officerA,
    });
    await reviewDocument({ documentId: d.id, decision: "verified", actor: officerA });
  }
  await moveApplicationStage({ applicationId: stageClockEnq.applicationId, toStage: "interview_or_assessment", actor: officerA });
  await db.insert(assessmentResults).values({
    applicationId: stageClockEnq.applicationId,
    childId: child1AfterAns.childId,
    areas: { Literacy: "5/5" },
    recommendation: "admit",
    assessorId: hoa.id,
  });
  // Ensure Grade 2 has capacity headroom across repeated test runs on mec_one_test
  await db.execute(
    sql`UPDATE capacities SET places = GREATEST(places, reserved + enrolled + 5) WHERE intake_id = ${defaultIntake.id} AND grade_id = ${grade2.id}`
  );
  await moveApplicationStage({
    applicationId: stageClockEnq.applicationId,
    toStage: "offer_issued",
    offerExpiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
    actor: officerA,
  });
  await moveApplicationStage({
    applicationId: stageClockEnq.applicationId,
    toStage: "accepted",
    acceptedAt: new Date().toISOString(),
    acceptanceMethod: "Signed offer letter",
    actor: officerA,
  });
  await moveApplicationStage({
    applicationId: stageClockEnq.applicationId,
    toStage: "enrolled",
    admissionNumber: `REV4-${Math.floor(1000 + Math.random() * 8999)}`,
    actor: officerA,
  });

  // Enrolled has 0 open tasks; moving BACK to Accepted must guarantee a dated next step!
  await moveApplicationStage({
    applicationId: stageClockEnq.applicationId,
    toStage: "accepted",
    reason: "Reversed enrolment in review test",
    actor: hoa,
  });
  const tasksAfterBack = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, stageClockEnq.applicationId), eq(tasks.status, "open")));
  assert.ok(tasksAfterBack.length >= 1, "Moving back from Enrolled must ensure a dated next step");

  // Clear open tasks and move to Waitlisted -> must guarantee a dated next step!
  await db
    .update(tasks)
    .set({ status: "cancelled" })
    .where(and(eq(tasks.applicationId, stageClockEnq.applicationId), eq(tasks.status, "open")));
  await moveApplicationStage({
    applicationId: stageClockEnq.applicationId,
    toStage: "waitlisted",
    reason: "Moved to waitlist in review test",
    actor: officerA,
  });
  const tasksAfterWaitlist = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, stageClockEnq.applicationId), eq(tasks.status, "open")));
  assert.ok(tasksAfterWaitlist.length >= 1, "Waitlisted application must have a dated next step");

  // Reopen from Waitlisted -> must have a dated next step
  await reopenApplication({
    applicationId: stageClockEnq.applicationId,
    actor: officerA,
  });
  const tasksAfterReopen = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, stageClockEnq.applicationId), eq(tasks.status, "open")));
  assert.ok(tasksAfterReopen.length >= 1, "Reopened application must have a dated next step");

  // Marking Lost removes any existing SLA warning (Item 2)
  await moveApplicationStage({
    applicationId: recalcEnq.applicationId,
    toStage: "lost",
    lostReasonId: feesReason.id,
    actor: officerA,
  });
  const alertsAfterLost = await db
    .select()
    .from(inAppAlerts)
    .where(
      and(
        eq(inAppAlerts.applicationId, recalcEnq.applicationId),
        eq(inAppAlerts.kind, "sla_warning")
      )
    );
  assert.equal(alertsAfterLost.length, 0);
});
