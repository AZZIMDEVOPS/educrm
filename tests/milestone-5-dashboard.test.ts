import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { and, desc, eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db } from "../src/db";
import {
  applications,
  auditLogs,
  capacities,
  children,
  families,
  grades,
  guardians,
  intakes,
  lostReasons,
  sections,
  stageChanges,
  tasks,
  users,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import {
  computeSuppressionMap,
  formatWorkingDuration,
  getDashboardActivityFeed,
  getDashboardData,
} from "../src/server/services/dashboard-service";
import {
  exportDashboardReport,
  sanitizeSpreadsheetCell,
} from "../src/server/services/dashboard-export-service";
import {
  changeFamilyOwner,
  ForbiddenError,
  listFamilies,
} from "../src/server/services/family-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import { getMyDayData } from "../src/server/services/my-day-service";
import { listOverdueFollowUpTasks } from "../src/server/services/overdue-service";
import { syncApplicationOwnersToFamily } from "../src/server/services/owner-sync-service";
import { getPipelineData } from "../src/server/services/pipeline-service";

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

test("Milestone 5: 12-application worked example, exact drill-downs, overall median 1 hr 45 min, overdue parity with My day, complementary suppression, RBAC, PDF/Excel exports & formula safety", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");
  const brian = await getTestActor("brian.kiptoo@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");
  const frontOffice = await getTestActor("reception@mec-test.local");

  // 1. Unit checks: formula sanitization & complementary suppression
  assert.equal(sanitizeSpreadsheetCell("=SUM(A1:A5)"), "'=SUM(A1:A5)");
  assert.equal(sanitizeSpreadsheetCell("+1+2"), "'+1+2");
  assert.equal(sanitizeSpreadsheetCell("-cmd"), "'-cmd");
  assert.equal(sanitizeSpreadsheetCell("@import"), "'@import");
  assert.equal(sanitizeSpreadsheetCell("Normal text"), "Normal text");
  assert.equal(sanitizeSpreadsheetCell(42), 42);

  // Exactly one cell under 5 -> suppresses BOTH that cell AND the next smallest >= 5
  assert.deepEqual(computeSuppressionMap([12, 8, 2]), [null, "complementary", "under_5"]);
  // Two cells under 5 -> neither recoverable by subtraction, no complementary needed
  assert.deepEqual(computeSuppressionMap([12, 3, 2]), [null, "under_5", "under_5"]);
  // No cells under 5 -> nothing suppressed
  assert.deepEqual(computeSuppressionMap([12, 8, 0]), [null, null, null]);

  assert.equal(formatWorkingDuration(105), "1 hr 45 min");
  assert.equal(formatWorkingDuration(90), "1 hr 30 min");
  assert.equal(formatWorkingDuration(180), "3 hrs");
  assert.equal(formatWorkingDuration(45), "45 min");
  assert.equal(formatWorkingDuration(null), "—");

  // 2. Create an isolated intake for the exact 12-application worked example
  const [exIntake] = await db
    .insert(intakes)
    .values({ name: "Term 2, 2027 (M5 Worked Example)", year: 2095, term: 2, isActive: true })
    .onConflictDoUpdate({
      target: [intakes.year, intakes.term],
      set: { name: "Term 2, 2027 (M5 Worked Example)", isActive: true },
    })
    .returning();

  // Clean any prior rows in this worked-example intake
  const oldApps = await db
    .select({ familyId: applications.familyId })
    .from(applications)
    .where(eq(applications.intakeId, exIntake.id));
  for (const oa of oldApps) {
    await db.delete(families).where(eq(families.id, oa.familyId));
  }

  const secRows = await db.select().from(sections);
  const gradeRows = await db.select().from(grades);
  const reasonRows = await db.select().from(lostReasons);

  const secBySlug = new Map(secRows.map((s) => [s.slug, s]));
  const gradeForSec = (slug: string) => {
    const sec = secBySlug.get(slug)!;
    return gradeRows.find((g) => g.sectionId === sec.id)!;
  };
  const feesReason = reasonRows.find((r) => r.slug === "fees")!;
  const distReason = reasonRows.find((r) => r.slug === "distance")!;

  const gPre = gradeForSec("pre-school");
  const gPri = gradeForSec("primary");
  const gJun = gradeForSec("junior");
  const gSen = gradeForSec("senior");

  // Set capacities: Pre-school 10, Primary 12, Junior 8, Senior 6
  await db.delete(capacities).where(eq(capacities.intakeId, exIntake.id));
  await db.insert(capacities).values([
    { intakeId: exIntake.id, gradeId: gPre.id, places: 10, reserved: 0, enrolled: 0 },
    { intakeId: exIntake.id, gradeId: gPri.id, places: 12, reserved: 0, enrolled: 0 },
    { intakeId: exIntake.id, gradeId: gJun.id, places: 8, reserved: 0, enrolled: 0 },
    { intakeId: exIntake.id, gradeId: gSen.id, places: 6, reserved: 0, enrolled: 0 },
  ]);

  const now = new Date("2027-01-13T11:00:00+03:00");
  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;

  type AppSpec = {
    code: string;
    secSlug: string;
    ownerId: string;
    channel: "website" | "telephone" | "walk_in" | "email" | "referral" | "qr_code";
    sourceLabel: string;
    createdAt: string;
    history: Array<
      | "new"
      | "contacted"
      | "qualified"
      | "application_started"
      | "application_complete"
      | "interview_or_assessment"
      | "offer_issued"
      | "accepted"
      | "enrolled"
      | "waitlisted"
      | "lost"
    >;
    currentStage:
      | "new"
      | "contacted"
      | "qualified"
      | "application_started"
      | "application_complete"
      | "interview_or_assessment"
      | "offer_issued"
      | "accepted"
      | "enrolled"
      | "waitlisted"
      | "lost"
      | "closed_duplicate";
    respStatus: "measured" | "not_measured" | "backfilled_clock";
    respMins: number | null;
    dueAt: string;
    respondedAt: string | null;
    offerLapsed?: boolean;
    overdueTask?: boolean;
    lostReasonId?: string;
    intakeNull?: boolean;
  };

  const specs: AppSpec[] = [
    {
      code: "A1",
      secSlug: "pre-school",
      ownerId: faith.id,
      channel: "website",
      sourceLabel: "Website form",
      createdAt: "2027-01-04T09:00:00+03:00",
      history: ["new", "contacted", "qualified", "application_started", "application_complete", "interview_or_assessment", "offer_issued", "accepted", "enrolled"],
      currentStage: "enrolled",
      respStatus: "measured",
      respMins: 60,
      dueAt: "2027-01-04T13:00:00+03:00",
      respondedAt: "2027-01-04T10:00:00+03:00",
    },
    {
      code: "A2",
      secSlug: "primary",
      ownerId: faith.id,
      channel: "website",
      sourceLabel: "Website form",
      createdAt: "2027-01-05T10:00:00+03:00",
      history: ["new", "contacted", "qualified", "application_started", "application_complete", "interview_or_assessment", "offer_issued", "accepted", "enrolled"],
      currentStage: "enrolled",
      respStatus: "measured",
      respMins: 120,
      dueAt: "2027-01-05T14:00:00+03:00",
      respondedAt: "2027-01-05T12:00:00+03:00",
    },
    {
      code: "A3",
      secSlug: "pre-school",
      ownerId: brian.id,
      channel: "walk_in",
      sourceLabel: "Walk-in",
      createdAt: "2027-01-06T09:00:00+03:00",
      // Starts directly at contacted (walk-in) -> still counted at Enquired AND Contacted!
      history: ["contacted", "qualified", "application_started", "application_complete", "interview_or_assessment", "offer_issued", "accepted"],
      currentStage: "accepted",
      respStatus: "measured",
      respMins: 30,
      dueAt: "2027-01-06T17:00:00+03:00",
      respondedAt: "2027-01-06T09:30:00+03:00",
    },
    {
      code: "A4",
      secSlug: "primary",
      ownerId: faith.id,
      channel: "referral",
      sourceLabel: "Parent referral",
      createdAt: "2027-01-07T11:00:00+03:00",
      history: ["new", "contacted", "qualified", "application_started", "application_complete", "interview_or_assessment", "offer_issued"],
      currentStage: "offer_issued",
      respStatus: "measured",
      respMins: 90,
      dueAt: "2027-01-07T15:00:00+03:00",
      respondedAt: "2027-01-07T12:30:00+03:00",
      overdueTask: true,
    },
    {
      code: "A5",
      secSlug: "junior",
      ownerId: brian.id,
      channel: "telephone",
      sourceLabel: "Telephone",
      createdAt: "2027-01-08T09:00:00+03:00",
      history: ["contacted", "qualified", "application_started", "application_complete", "interview_or_assessment", "offer_issued"],
      currentStage: "offer_issued",
      respStatus: "measured",
      respMins: 180,
      dueAt: "2027-01-08T17:00:00+03:00",
      respondedAt: "2027-01-08T12:00:00+03:00",
      offerLapsed: true,
      overdueTask: true,
    },
    {
      code: "A6",
      secSlug: "primary",
      ownerId: faith.id,
      channel: "website",
      sourceLabel: "Website form",
      createdAt: "2027-01-11T08:30:00+03:00",
      // Backward move app_started -> qualified -> app_started -> must count ONCE per stage!
      history: ["new", "contacted", "qualified", "application_started", "qualified", "application_started", "application_complete", "interview_or_assessment"],
      currentStage: "interview_or_assessment",
      respStatus: "measured",
      respMins: 300,
      dueAt: "2027-01-11T12:30:00+03:00",
      respondedAt: "2027-01-11T13:30:00+03:00",
    },
    {
      code: "A7",
      secSlug: "pre-school",
      ownerId: brian.id,
      channel: "email",
      sourceLabel: "Admissions email",
      createdAt: "2027-01-11T09:00:00+03:00",
      // Lost then reopened -> NOT counted in Lost, counted ONCE in funnel!
      history: ["new", "contacted", "qualified", "lost", "qualified", "application_started"],
      currentStage: "application_started",
      respStatus: "measured",
      respMins: 210,
      dueAt: "2027-01-11T13:00:00+03:00",
      respondedAt: "2027-01-11T12:30:00+03:00",
    },
    {
      code: "A8",
      secSlug: "junior",
      ownerId: faith.id,
      channel: "website",
      sourceLabel: "Website form",
      createdAt: "2027-01-11T10:00:00+03:00",
      history: ["new", "contacted", "lost"],
      currentStage: "lost",
      respStatus: "measured",
      respMins: 45,
      dueAt: "2027-01-11T14:00:00+03:00",
      respondedAt: "2027-01-11T10:45:00+03:00",
      lostReasonId: feesReason.id,
    },
    {
      code: "A9",
      secSlug: "senior",
      ownerId: brian.id,
      channel: "qr_code",
      sourceLabel: "Banner, Ngong Road",
      createdAt: "2027-01-12T08:30:00+03:00",
      history: ["new", "contacted", "qualified", "lost"],
      currentStage: "lost",
      respStatus: "measured",
      respMins: null,
      dueAt: "2027-01-12T12:30:00+03:00", // Past due -> missed!
      respondedAt: null,
      lostReasonId: distReason.id,
    },
    {
      code: "A10",
      secSlug: "senior",
      ownerId: faith.id,
      channel: "website",
      sourceLabel: "Website form",
      createdAt: "2027-01-13T09:30:00+03:00",
      history: ["new"],
      currentStage: "new",
      respStatus: "measured",
      respMins: null,
      dueAt: "2027-01-13T13:30:00+03:00", // Still inside target -> excluded from denominator!
      respondedAt: null,
    },
    {
      code: "A11",
      secSlug: "pre-school",
      ownerId: brian.id,
      channel: "telephone",
      sourceLabel: "Telephone",
      createdAt: "2027-01-08T14:00:00+03:00",
      history: ["contacted", "qualified", "waitlisted"],
      currentStage: "waitlisted",
      respStatus: "not_measured", // Excluded from target & median!
      respMins: null,
      dueAt: "2027-01-08T17:00:00+03:00",
      respondedAt: null,
      overdueTask: true,
    },
    {
      code: "A12",
      secSlug: "primary",
      ownerId: faith.id,
      channel: "email",
      sourceLabel: "Admissions email",
      createdAt: "2027-01-12T15:00:00+03:00",
      history: ["new"],
      currentStage: "new",
      respStatus: "backfilled_clock", // Excluded from target & median!
      respMins: null,
      dueAt: "2027-01-13T10:00:00+03:00",
      respondedAt: null,
    },
    // A13: closed_duplicate -> must be excluded everywhere!
    {
      code: "A13",
      secSlug: "primary",
      ownerId: faith.id,
      channel: "website",
      sourceLabel: "Website form",
      createdAt: "2027-01-11T11:00:00+03:00",
      history: ["new"],
      currentStage: "closed_duplicate",
      respStatus: "measured",
      respMins: 10,
      dueAt: "2027-01-11T15:00:00+03:00",
      respondedAt: "2027-01-11T11:10:00+03:00",
    },
  ];

  const createdFamilyIds: string[] = [];
  for (const sp of specs) {
    const g = gradeForSec(sp.secSlug);
    const createdAt = new Date(sp.createdAt);
    const [fam] = await db
      .insert(families)
      .values({
        displayName: `WorkedEx ${sp.code} Family`,
        ownerId: sp.ownerId,
        createdBy: admin.id,
        createdAt,
        updatedAt: createdAt,
      })
      .returning();
    createdFamilyIds.push(fam.id);

    const [guard] = await db
      .insert(guardians)
      .values({
        familyId: fam.id,
        name: `WorkedEx ${sp.code} Parent`,
        relationship: "Parent",
        phonePrimary: `+254799${tag}${sp.code.replace("A", "").padStart(2, "0")}`,
      })
      .returning();
    await db
      .update(families)
      .set({ primaryGuardianId: guard.id })
      .where(eq(families.id, fam.id));

    const [ch] = await db
      .insert(children)
      .values({ familyId: fam.id, name: `WorkedEx ${sp.code} Child` })
      .returning();

    const [app] = await db
      .insert(applications)
      .values({
        reference: `MEC-2095-${tag}-${sp.code}`,
        familyId: fam.id,
        childId: ch.id,
        sectionId: g.sectionId,
        gradeId: g.id,
        intakeId: sp.intakeNull ? null : exIntake.id,
        stage: sp.currentStage,
        ownerId: sp.ownerId,
        firstChannel: sp.channel,
        firstSourceLabel: sp.sourceLabel,
        firstResponseStatus: sp.respStatus,
        firstResponseDueAt: new Date(sp.dueAt),
        firstRespondedAt: sp.respondedAt ? new Date(sp.respondedAt) : null,
        firstResponseWorkingMins: sp.respMins,
        offerIssuedAt:
          sp.currentStage === "offer_issued" ||
          sp.currentStage === "accepted" ||
          sp.currentStage === "enrolled"
            ? createdAt
            : null,
        offerExpiresAt:
          sp.currentStage === "offer_issued"
            ? new Date(sp.offerLapsed ? "2027-01-12T10:00:00+03:00" : "2027-01-20T17:00:00+03:00")
            : null,
        offerLapsedAt: sp.offerLapsed ? new Date("2027-01-12T10:05:00+03:00") : null,
        lostReasonId: sp.lostReasonId ?? null,
        lastActivityAt: createdAt,
        createdBy: admin.id,
        createdAt,
        updatedAt: createdAt,
      })
      .returning();

    for (let idx = 0; idx < sp.history.length; idx++) {
      await db.insert(stageChanges).values({
        applicationId: app.id,
        fromStage: idx === 0 ? null : sp.history[idx - 1],
        toStage: sp.history[idx],
        changedBy: sp.ownerId,
        createdAt: new Date(createdAt.getTime() + idx * 60_000),
      });
    }

    if (sp.overdueTask) {
      await db.insert(tasks).values({
        familyId: fam.id,
        applicationId: app.id,
        type: "call",
        title: `Overdue follow-up ${sp.code}`,
        dueAt: new Date("2027-01-12T10:00:00+03:00"),
        ownerId: sp.ownerId,
        status: "open",
        taskKind: "manual",
      });
    }
  }

  try {
    // 3. Assert EVERY figure in the 12-application worked example!
    const dash = await getDashboardData(hoa, {
      intakeId: exIntake.id,
      now,
      skipMaintenance: true,
    });

    assert.equal(dash.summary.enquiries, 12);
    assert.equal(dash.summary.enquiriesThisWeek, 6);
    assert.equal(dash.summary.stillOpen, 7);
    assert.equal(dash.summary.enrolled, 2);
    assert.equal(dash.summary.enrolledPct, 17);
    assert.equal(dash.summary.repliesDue, 9);
    assert.equal(dash.summary.repliesOnTarget, 7);
    assert.equal(dash.summary.answeredWithinTargetPct, 78);
    assert.equal(dash.summary.medianFirstReplyMins, 105);
    assert.equal(dash.summary.medianFirstReplyLabel, "1 hr 45 min");
    assert.equal(dash.summary.overdueFollowUps, 3);

    // Weekly enquiries (Mon 4 Jan = 6, Mon 11 Jan = 6 so far)
    assert.equal(dash.weeklyEnquiries.weeks.length, 2);
    assert.equal(dash.weeklyEnquiries.weeks[0].weekStart, "2027-01-04");
    assert.equal(dash.weeklyEnquiries.weeks[0].count, 6);
    assert.equal(dash.weeklyEnquiries.weeks[1].weekStart, "2027-01-11");
    assert.equal(dash.weeklyEnquiries.weeks[1].count, 6);
    assert.equal(dash.weeklyEnquiries.weeks[1].isCurrentWeek, true);
    assert.equal(dash.weeklyEnquiries.weeks[1].daysSoFar, 3);

    // Funnel (furthest stage ever reached, deduplicated)
    assert.deepEqual(
      dash.funnel?.rows.map((r) => r.count),
      [12, 10, 9, 7, 6, 6, 5, 3, 2]
    );

    // Sources
    const srcByKey = new Map(dash.sources.map((s) => [s.sourceKey, s]));
    assert.equal(srcByKey.get("website")?.enquiries, 5);
    assert.equal(srcByKey.get("website")?.enrolled, 2);
    assert.equal(srcByKey.get("website")?.conversionPct, 40);
    assert.equal(srcByKey.get("telephone")?.enquiries, 2);
    assert.equal(srcByKey.get("email")?.enquiries, 2);
    assert.equal(srcByKey.get("walk_in_or_open_day")?.enquiries, 1);
    assert.equal(srcByKey.get("referral")?.enquiries, 1);
    assert.equal(srcByKey.get("qr_code")?.enquiries, 1);

    // Places left
    const plByName = new Map(dash.placesLeft?.rows.map((p) => [p.name, p]));
    assert.equal(plByName.get("Pre-school")?.taken, 2);
    assert.equal(plByName.get("Pre-school")?.held, 0);
    assert.equal(plByName.get("Pre-school")?.left, 8);
    assert.equal(plByName.get("Primary")?.taken, 1);
    assert.equal(plByName.get("Primary")?.held, 1);
    assert.equal(plByName.get("Primary")?.left, 10);
    assert.equal(plByName.get("Junior")?.taken, 0);
    assert.equal(plByName.get("Junior")?.held, 0); // A5 lapsed -> NOT held!
    assert.equal(plByName.get("Junior")?.left, 8);
    assert.equal(plByName.get("Senior")?.taken, 0);
    assert.equal(plByName.get("Senior")?.left, 6);

    // Lost reasons (reopened A7 NOT counted; Part A #1 single wording)
    assert.equal(dash.lostReasons?.totalClosed, 2);
    assert.equal(dash.lostReasons?.displayTotal, "2 closed, each with one reason.");
    assert.equal(
      (dash.lostReasons?.displayTotal.match(/each with one reason/g) ?? []).length,
      1
    );
    assert.equal(dash.lostReasons?.rows.length, 2);

    // Officers (including Item 10: targetsMissed)
    const offById = new Map(dash.officers?.map((o) => [o.ownerId, o]));
    assert.equal(offById.get(faith.id)?.openCount, 4);
    assert.equal(offById.get(faith.id)?.medianFirstReplyLabel, "1 hr 30 min");
    assert.equal(offById.get(faith.id)?.overdueCount, 1);
    assert.equal(offById.get(faith.id)?.targetsMissed, 1); // A6 missed target
    assert.equal(offById.get(brian.id)?.openCount, 3);
    assert.equal(offById.get(brian.id)?.medianFirstReplyLabel, "3 hrs");
    assert.equal(offById.get(brian.id)?.overdueCount, 2);
    assert.equal(offById.get(brian.id)?.targetsMissed, 1); // A9 missed target

    // Item 10: First reply by channel (RPT-05) for HoA/Admin only
    assert.ok(dash.firstReplyByChannel && dash.firstReplyByChannel.length > 0);
    const webCh = dash.firstReplyByChannel.find((c) => c.channel === "website");
    assert.equal(webCh?.repliesDue, 4); // A1, A2, A6, A8 (A10 still inside target)
    assert.equal(webCh?.targetsMissed, 1); // A6
    const qrCh = dash.firstReplyByChannel.find((c) => c.channel === "qr_code");
    assert.equal(qrCh?.repliesDue, 1); // A9
    assert.equal(qrCh?.targetsMissed, 1); // A9 unanswered past due

    // 4. Exact drill-down verification (Requirement #7 + Item 4 responseStatus=due late markers)
    const qualifiedList = await listFamilies(
      { intakeId: exIntake.id, everStage: "qualified" },
      hoa
    );
    assert.equal(qualifiedList.length, 9);

    const week2List = await listFamilies(
      { intakeId: exIntake.id, week: "2027-01-11" },
      hoa
    );
    assert.equal(week2List.length, 6);

    const webList = await listFamilies(
      { intakeId: exIntake.id, source: "website" },
      hoa
    );
    assert.equal(webList.length, 5);

    const dueList = await listFamilies(
      { intakeId: exIntake.id, responseStatus: "due", now },
      hoa
    );
    assert.equal(dueList.length, 9);
    const lateRefs = dueList.flatMap((f) =>
      f.children.filter((a) => a.responseTargetMissed).map((a) => a.reference)
    );
    assert.equal(lateRefs.length, 2, "Exactly A6 and A9 should be marked late");
    assert.ok(lateRefs.some((r) => r.endsWith("-A6")));
    assert.ok(lateRefs.some((r) => r.endsWith("-A9")));

    // 5. Overdue parity with My day (All intakes, All sections) — Requirement #6
    const [allDash, myDayAll, faithDash, myDayFaith] = await Promise.all([
      getDashboardData(hoa, { intakeId: "all", sectionId: "all", skipMaintenance: true }),
      getMyDayData(hoa, {}),
      getDashboardData(faith, { intakeId: "all", sectionId: "all", skipMaintenance: true }),
      getMyDayData(faith, {}),
    ]);
    assert.equal(allDash.summary.overdueFollowUps, myDayAll.counts.overdueFollowUps);
    assert.equal(faithDash.summary.overdueFollowUps, myDayFaith.counts.overdueFollowUps);

    // 6. Role scoping & small-number suppression on Leadership, Marketing, Officer, Front Office
    const leadDash = await getDashboardData(leadership, {
      intakeId: exIntake.id,
      now,
      skipMaintenance: true,
    });
    assert.equal(leadDash.officers, null);
    assert.equal(leadDash.firstReplyByChannel, null);
    assert.equal(leadDash.canViewActivity, false);
    assert.equal(leadDash.canExport, true);
    assert.equal(leadDash.summary.links.enquiries, null);
    assert.equal(leadDash.summary.links.overdueFollowUps, null);
    assert.equal(leadDash.hasSuppressedCells, true);
    // Item 8a: Lost reasons < 5 total -> "Fewer than 5 closed", no reasons, no exact total
    assert.equal(leadDash.lostReasons?.suppressedTotal, true);
    assert.equal(leadDash.lostReasons?.totalClosed, null);
    assert.equal(leadDash.lostReasons?.displayTotal, "Fewer than 5 closed");
    assert.equal(leadDash.lostReasons?.rows.length, 0);
    // Item 8c: Leadership Places left shows EXACT taken/held/left (never suppressed)
    const leadPre = leadDash.placesLeft?.rows.find((p) => p.name === "Pre-school");
    assert.equal(leadPre?.taken, 2);
    assert.equal(leadPre?.held, 0);
    assert.equal(leadPre?.left, 8);
    assert.equal(leadPre?.suppressed, null);
    // In sources: website=5, others are 1-2 (<5), so small ones are suppressed as "< 5" with null count, and listed last!
    const leadPhone = leadDash.sources.find((s) => s.sourceKey === "telephone");
    assert.equal(leadPhone?.enquiries, null);
    assert.equal(leadPhone?.displayEnquiries, "< 5");
    assert.equal(leadPhone?.href, null);
    assert.equal(leadDash.sources[0].sourceKey, "website", "Visible source must come before suppressed rows");
    await assert.rejects(() => getDashboardActivityFeed(leadership, {}), ForbiddenError);

    const mktDash = await getDashboardData(marketing, {
      intakeId: exIntake.id,
      now,
      skipMaintenance: true,
    });
    assert.equal(mktDash.officers, null);
    assert.equal(mktDash.firstReplyByChannel, null);
    assert.equal(mktDash.funnel, null);
    assert.equal(mktDash.placesLeft, null);
    assert.equal(mktDash.lostReasons, null);
    assert.equal(mktDash.summary.overdueFollowUps, null);
    assert.equal(mktDash.summary.links.enquiries, null);
    assert.equal(mktDash.canExport, true);
    await assert.rejects(() => getDashboardActivityFeed(marketing, {}), ForbiddenError);

    // Officer sees own performance only, cannot export/view activity/firstReplyByChannel, and cannot click school-wide Places left
    const offDash = await getDashboardData(faith, {
      intakeId: exIntake.id,
      now,
      skipMaintenance: true,
    });
    assert.equal(offDash.summary.enquiries, 7); // A1, A2, A4, A6, A8, A10, A12
    assert.equal(offDash.officers?.length, 1);
    assert.equal(offDash.officers?.[0].ownerId, faith.id);
    assert.equal(offDash.firstReplyByChannel, null);
    assert.equal(offDash.canExport, false);
    assert.ok(
      offDash.placesLeft?.rows.every((r) => r.href === null),
      "Officers must not have clickable drill-down links on school-wide Places left"
    );
    await assert.rejects(
      () => exportDashboardReport(faith, { format: "xlsx", intakeId: exIntake.id }),
      ForbiddenError
    );
    await assert.rejects(() => getDashboardActivityFeed(faith, {}), ForbiddenError);

    // Front Office refused everywhere
    await assert.rejects(() => getDashboardData(frontOffice, {}), ForbiddenError);
    await assert.rejects(() => getDashboardActivityFeed(frontOffice, {}), ForbiddenError);
    await assert.rejects(
      () => exportDashboardReport(frontOffice, { format: "pdf" }),
      ForbiddenError
    );

    // 7. Item 5 & 6 & 10: PDF exact page count (no blank pages), Nairobi filename, "1 day so far", real Excel types, RPT-05 export
    const pdfOut = await exportDashboardReport(hoa, {
      format: "pdf",
      intakeId: exIntake.id,
      now: new Date("2027-01-11T10:00:00+03:00"), // Monday -> "1 day so far"
    });
    assert.equal(pdfOut.buffer.subarray(0, 5).toString("utf8"), "%PDF-");
    const pdfRaw = pdfOut.buffer.toString("latin1");
    const pdfPageCount = (pdfRaw.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length;
    assert.ok(
      pdfPageCount >= 1 && pdfPageCount <= 4,
      `PDF should have 1-4 real pages with no blank pages, got ${pdfPageCount}`
    );

    // Nairobi date in filename: 2026-12-27 22:29 UTC = 2026-12-28 01:29 EAT -> 2026-12-28
    const xlsxHoa = await exportDashboardReport(hoa, {
      format: "xlsx",
      intakeId: exIntake.id,
      now: new Date("2026-12-27T22:29:00Z"),
    });
    assert.equal(xlsxHoa.filename, "mec-one-dashboard-2026-12-28.xlsx");
    const wbHoa = new ExcelJS.Workbook();
    await wbHoa.xlsx.load(xlsxHoa.buffer as unknown as ArrayBuffer);
    const sumSheet = wbHoa.getWorksheet("Summary");
    assert.ok(sumSheet);
    // Real percentage number on Summary sheet
    let foundPctNumber = false;
    sumSheet.eachRow((row) => {
      if (row.getCell(1).value === "Answered within target") {
        assert.equal(typeof row.getCell(2).value, "number");
        assert.equal(row.getCell(2).numFmt, "0%");
        foundPctNumber = true;
      }
    });
    assert.ok(foundPctNumber, "Summary sheet must store percentage as a real Excel number");
    // Real Date on Weekly enquiries sheet
    const wkSheet = wbHoa.getWorksheet("Weekly enquiries");
    assert.ok(wkSheet);
    assert.ok(wkSheet.getRow(2).getCell(1).value instanceof Date, "Week starting must be a real Date");
    // Real numbers on Places left sheet
    const plSheet = wbHoa.getWorksheet("Places left");
    assert.ok(plSheet);
    assert.equal(typeof plSheet.getRow(2).getCell(2).value, "number", "Taken must be a real number");
    assert.equal(typeof plSheet.getRow(2).getCell(4).value, "number", "Left must be a real number");
    // RPT-05 sheet & Officers Missed column
    assert.ok(wbHoa.getWorksheet("First reply by channel"), "HoA Excel must include First reply by channel sheet");
    const offSheet = wbHoa.getWorksheet("Officers");
    assert.ok(offSheet);
    assert.equal(offSheet.getRow(1).getCell(4).value, "Targets missed");

    const xlsxLead = await exportDashboardReport(leadership, {
      format: "xlsx",
      intakeId: exIntake.id,
      now,
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxLead.buffer as unknown as ArrayBuffer);
    assert.equal(wb.getWorksheet("Officers"), undefined, "Leadership Excel must NEVER include Officers sheet");
    assert.equal(wb.getWorksheet("First reply by channel"), undefined, "Leadership Excel must NEVER include First reply by channel");
    assert.ok(wb.getWorksheet("Summary"), "Leadership Excel must include Summary sheet");
    const leadLostSheet = wb.getWorksheet("Why families were lost");
    assert.ok(leadLostSheet);
    assert.equal(leadLostSheet.getRow(2).getCell(2).value, "Fewer than 5 closed");
    assert.equal(leadLostSheet.rowCount, 2, "Suppressed lost reasons sheet must not list individual reasons");

    // Verify "1 day so far" singular wording when today is Monday
    const mondayDash = await getDashboardData(hoa, {
      intakeId: exIntake.id,
      now: new Date("2027-01-11T10:00:00+03:00"),
      skipMaintenance: true,
    });
    const currentWk = mondayDash.weeklyEnquiries.weeks.find((w) => w.isCurrentWeek);
    assert.equal(currentWk?.daysSoFar, 1);

    const [auditRow] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "report.export"))
      .orderBy(desc(auditLogs.createdAt))
      .limit(1);
    assert.ok(auditRow, "Export must be logged in audit_logs");
  } finally {
    // Clean up worked-example data
    for (const fid of createdFamilyIds) {
      await db.delete(families).where(eq(families.id, fid));
    }
    await db.delete(capacities).where(eq(capacities.intakeId, exIntake.id));
    await db.delete(intakes).where(eq(intakes.id, exIntake.id));
  }
});

test("Milestone 5 performance: Dashboard aggregates 5,000 applications cleanly under 2 seconds", async () => {
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");

  const [perfIntake] = await db
    .insert(intakes)
    .values({ name: "Perf 5000 Intake", year: 2096, term: 1, isActive: true })
    .onConflictDoUpdate({
      target: [intakes.year, intakes.term],
      set: { name: "Perf 5000 Intake", isActive: true },
    })
    .returning();

  const [sec] = await db.select().from(sections).limit(1);
  const [grade] = await db.select().from(grades).where(eq(grades.sectionId, sec.id)).limit(1);

  const [perfFam] = await db
    .insert(families)
    .values({ displayName: "Perf5000 Family", ownerId: faith.id, createdBy: hoa.id })
    .returning();
  const [perfChild] = await db
    .insert(children)
    .values({ familyId: perfFam.id, name: "Perf5000 Child" })
    .returning();

  try {
    // Insert 5,000 synthetic applications in a single fast SQL statement
    await db.execute(sql`
      INSERT INTO applications (
        reference, family_id, child_id, section_id, grade_id, intake_id,
        stage, owner_id, first_channel, first_source_label,
        first_response_status, first_response_working_mins,
        first_responded_at, first_response_due_at,
        created_by, created_at, updated_at, last_activity_at
      )
      SELECT
        'PERF5K-' || g::text,
        ${perfFam.id}::uuid,
        ${perfChild.id}::uuid,
        ${sec.id}::uuid,
        ${grade.id}::uuid,
        ${perfIntake.id}::uuid,
        (ARRAY['new','contacted','qualified','application_started','offer_issued','accepted','enrolled','lost'])[1 + (g % 8)]::application_stage,
        ${faith.id}::uuid,
        (ARRAY['website','telephone','walk_in','email','referral','qr_code'])[1 + (g % 6)]::enquiry_channel,
        'Perf Source',
        'measured',
        30 + (g % 180),
        NOW() - ((g % 30) || ' days')::interval,
        NOW() - ((g % 30) || ' days')::interval + interval '4 hours',
        ${hoa.id}::uuid,
        NOW() - ((g % 45) || ' days')::interval,
        NOW(),
        NOW()
      FROM generate_series(1, 5000) AS g
    `);

    const t0 = performance.now();
    const dash = await getDashboardData(hoa, {
      intakeId: perfIntake.id,
      skipMaintenance: true,
    });
    const elapsedMs = Math.round(performance.now() - t0);

    assert.equal(dash.summary.enquiries, 5000);
    assert.ok(
      elapsedMs < 2000,
      `Expected 5,000-application dashboard query < 2000 ms, took ${elapsedMs} ms`
    );
    console.log(`  [perf] 5,000-application dashboard aggregation completed in ${elapsedMs} ms`);
  } finally {
    await db.delete(families).where(eq(families.id, perfFam.id));
    await db.delete(intakes).where(eq(intakes.id, perfIntake.id));
  }
});

test("Milestone 5 review item 1: owner stays in sync across reassign, merge, undo merge, and repeatable owner-sync correction", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const faith = await getTestActor("faith.achieng@mec-test.local");
  const brian = await getTestActor("brian.kiptoo@mec-test.local");

  const [sec] = await db.select().from(sections).limit(1);
  const [grade] = await db.select().from(grades).where(eq(grades.sectionId, sec.id)).limit(1);
  const [intake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);

  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;

  // Create Family A (Faith) with 1 open app + 1 enrolled app
  const [famA] = await db
    .insert(families)
    .values({ displayName: `SyncA ${tag}`, ownerId: faith.id, createdBy: admin.id })
    .returning();
  const [gA] = await db
    .insert(guardians)
    .values({ familyId: famA.id, name: `SyncA Parent ${tag}`, relationship: "Parent", phonePrimary: `+25479811${tag}` })
    .returning();
  await db.update(families).set({ primaryGuardianId: gA.id }).where(eq(families.id, famA.id));
  const [cA1] = await db.insert(children).values({ familyId: famA.id, name: "Child A1" }).returning();
  const [cA2] = await db.insert(children).values({ familyId: famA.id, name: "Child A2" }).returning();
  const [appA1] = await db
    .insert(applications)
    .values({
      reference: `SYNC-${tag}-A1`,
      familyId: famA.id,
      childId: cA1.id,
      sectionId: sec.id,
      gradeId: grade.id,
      intakeId: intake.id,
      stage: "contacted",
      ownerId: faith.id,
      firstChannel: "website",
      firstSourceLabel: "Website form",
      createdBy: admin.id,
    })
    .returning();
  const [appA2] = await db
    .insert(applications)
    .values({
      reference: `SYNC-${tag}-A2`,
      familyId: famA.id,
      childId: cA2.id,
      sectionId: sec.id,
      gradeId: grade.id,
      intakeId: intake.id,
      stage: "enrolled",
      ownerId: faith.id,
      firstChannel: "website",
      firstSourceLabel: "Website form",
      createdBy: admin.id,
    })
    .returning();

  // Create Family B (Faith) with 1 open app + 1 open task
  const [famB] = await db
    .insert(families)
    .values({ displayName: `SyncB ${tag}`, ownerId: faith.id, createdBy: admin.id })
    .returning();
  const [gB] = await db
    .insert(guardians)
    .values({ familyId: famB.id, name: `SyncB Parent ${tag}`, relationship: "Parent", phonePrimary: `+25479822${tag}` })
    .returning();
  await db.update(families).set({ primaryGuardianId: gB.id }).where(eq(families.id, famB.id));
  const [cB1] = await db.insert(children).values({ familyId: famB.id, name: "Child B1" }).returning();
  const [appB1] = await db
    .insert(applications)
    .values({
      reference: `SYNC-${tag}-B1`,
      familyId: famB.id,
      childId: cB1.id,
      sectionId: sec.id,
      gradeId: grade.id,
      intakeId: intake.id,
      stage: "new",
      ownerId: faith.id,
      firstChannel: "telephone",
      firstSourceLabel: "Telephone",
      createdBy: admin.id,
    })
    .returning();
  const [taskB1] = await db
    .insert(tasks)
    .values({
      familyId: famB.id,
      applicationId: appB1.id,
      type: "call",
      title: "Call SyncB",
      dueAt: new Date(Date.now() + 86_400_000),
      ownerId: faith.id,
      status: "open",
      taskKind: "manual",
    })
    .returning();

  try {
    // 1. Reassign Family A from Faith -> Brian: ALL apps (including enrolled!) must follow
    await changeFamilyOwner(
      { familyId: famA.id, newOwnerId: brian.id, handoverNote: "Reassign test handover" },
      hoa
    );
    const [afterReassignA1] = await db.select().from(applications).where(eq(applications.id, appA1.id));
    const [afterReassignA2] = await db.select().from(applications).where(eq(applications.id, appA2.id));
    assert.equal(afterReassignA1.ownerId, brian.id);
    assert.equal(afterReassignA2.ownerId, brian.id, "Enrolled application must also update owner on reassign");

    // 2. Merge Family B (Faith) into Family A (Brian): moved app & open task must adopt Brian
    const merged = await executeFamilyMerge({
      sourceFamilyId: famB.id,
      targetFamilyId: famA.id,
      combineGuardians: [],
      combineChildren: [],
      actor: hoa,
    });
    const [afterMergeB1] = await db.select().from(applications).where(eq(applications.id, appB1.id));
    const [afterMergeTaskB1] = await db.select().from(tasks).where(eq(tasks.id, taskB1.id));
    assert.equal(afterMergeB1.familyId, famA.id);
    assert.equal(afterMergeB1.ownerId, brian.id, "Merged application must adopt surviving family owner");
    assert.equal(afterMergeTaskB1.ownerId, brian.id, "Merged open task must adopt surviving family owner");

    // 3. Undo merge: restored app & open task must return to Faith (Family B's owner)
    await undoFamilyMerge({ mergeId: merged.id, actor: hoa });
    const [afterUndoB1] = await db.select().from(applications).where(eq(applications.id, appB1.id));
    const [afterUndoTaskB1] = await db.select().from(tasks).where(eq(tasks.id, taskB1.id));
    assert.equal(afterUndoB1.familyId, famB.id);
    assert.equal(afterUndoB1.ownerId, faith.id, "Undone application must restore original family owner");
    assert.equal(afterUndoTaskB1.ownerId, faith.id, "Undone open task must restore original family owner");

    // 4. Simulate legacy drift & verify repeatable syncApplicationOwnersToFamily + audit log
    await db.update(applications).set({ ownerId: faith.id }).where(eq(applications.id, appA1.id));
    const [taskA1] = await db
      .insert(tasks)
      .values({
        familyId: famA.id,
        applicationId: appA1.id,
        type: "call",
        title: "Drifted task",
        dueAt: new Date(Date.now() + 86_400_000),
        ownerId: faith.id,
        status: "open",
        taskKind: "manual",
      })
      .returning();

    const sync1 = await syncApplicationOwnersToFamily(admin);
    assert.ok(sync1.applicationsUpdated >= 1, "Sync must fix drifted application");
    assert.ok(sync1.openTasksUpdated >= 1, "Sync must fix drifted open task");

    const [fixedApp] = await db.select().from(applications).where(eq(applications.id, appA1.id));
    const [fixedTask] = await db.select().from(tasks).where(eq(tasks.id, taskA1.id));
    assert.equal(fixedApp.ownerId, brian.id);
    assert.equal(fixedTask.ownerId, brian.id);

    const [syncAudit] = await db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.action, "application.owner_synced"), eq(auditLogs.entityId, appA1.id)))
      .limit(1);
    assert.ok(syncAudit, "Owner sync must write an audit entry for each updated application");

    // Repeatable: second run updates 0 rows
    const sync2 = await syncApplicationOwnersToFamily(admin);
    assert.equal(sync2.applicationsUpdated, 0);
    assert.equal(sync2.openTasksUpdated, 0);
  } finally {
    await db.delete(families).where(eq(families.id, famA.id));
    await db.delete(families).where(eq(families.id, famB.id));
  }
});

test("Milestone 5 review items 2, 3, 8b, 9 & ALSO: Unassigned & deactivated officers, 3 overdue tasks for 2 children, within-source campaign suppression listed last, no-capacity grades excluded from section totals, and Pipeline/Dashboard no-intake parity", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");

  const [testIntake] = await db
    .insert(intakes)
    .values({ name: "M5 Review Edge Cases Intake", year: 2097, term: 1, isActive: true })
    .onConflictDoUpdate({
      target: [intakes.year, intakes.term],
      set: { name: "M5 Review Edge Cases Intake", isActive: true },
    })
    .returning();

  const secRows = await db.select().from(sections);
  const gradeRows = await db.select().from(grades);
  const preSec = secRows.find((s) => s.slug === "pre-school")!;
  const preGrades = gradeRows.filter((g) => g.sectionId === preSec.id);
  const playgroup = preGrades.find((g) => g.name.toLowerCase().includes("playgroup")) ?? preGrades[0];
  const pp1 = preGrades.find((g) => g.name === "PP1") ?? preGrades[1] ?? preGrades[0];
  const pp2 = preGrades.find((g) => g.name === "PP2") ?? preGrades[2] ?? pp1;

  // Set capacity ONLY on PP1 (10) and PP2 (10); Playgroup has NO places set (0)
  await db.delete(capacities).where(eq(capacities.intakeId, testIntake.id));
  await db.insert(capacities).values([
    { intakeId: testIntake.id, gradeId: pp1.id, places: 10, reserved: 0, enrolled: 0 },
    { intakeId: testIntake.id, gradeId: pp2.id, places: 10, reserved: 0, enrolled: 0 },
  ]);

  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;

  // Create a deactivated officer with 1 open application
  const [deactUser] = await db
    .insert(users)
    .values({
      email: `deact-m5-${tag}@mec-test.local`,
      name: "Former Officer",
      role: "admissions_officer",
      passwordHash: "not-used",
      status: "deactivated",
    })
    .returning();

  const createdFamilyIds: string[] = [];

  async function addApp(opts: {
    suffix: string;
    gradeId: string;
    intakeId: string | null;
    stage: "new" | "contacted" | "enrolled" | "lost";
    ownerId: string | null;
    channel: "email" | "qr_code" | "website";
    sourceLabel: string;
  }) {
    const [fam] = await db
      .insert(families)
      .values({ displayName: `Edge ${tag} ${opts.suffix}`, ownerId: opts.ownerId, createdBy: admin.id })
      .returning();
    createdFamilyIds.push(fam.id);
    const [g] = await db
      .insert(guardians)
      .values({
        familyId: fam.id,
        name: `Edge Parent ${opts.suffix}`,
        relationship: "Parent",
        phonePrimary: `+254797${tag}${String(createdFamilyIds.length).padStart(2, "0")}`,
      })
      .returning();
    await db.update(families).set({ primaryGuardianId: g.id }).where(eq(families.id, fam.id));
    const [ch] = await db
      .insert(children)
      .values({ familyId: fam.id, name: `Edge Child ${opts.suffix}` })
      .returning();
    const [app] = await db
      .insert(applications)
      .values({
        reference: `EDGE-${tag}-${opts.suffix}`,
        familyId: fam.id,
        childId: ch.id,
        sectionId: preSec.id,
        gradeId: opts.gradeId,
        intakeId: opts.intakeId,
        stage: opts.stage,
        ownerId: opts.ownerId,
        firstChannel: opts.channel,
        firstSourceLabel: opts.sourceLabel,
        createdBy: admin.id,
      })
      .returning();
    return { fam, ch, app };
  }

  try {
    // Email (12 total): 8 "Admissions email" + 4 "Direct email" -> BOTH must be suppressed within Email!
    for (let i = 1; i <= 8; i++) {
      await addApp({
        suffix: `EM-A${i}`,
        gradeId: i <= 4 ? pp1.id : pp2.id,
        intakeId: testIntake.id,
        stage: i <= 4 ? "enrolled" : "contacted", // 4 enrolled in PP1
        ownerId: i === 5 ? null : i === 6 ? deactUser.id : hoa.id, // 1 Unassigned, 1 Deactivated officer
        channel: "email",
        sourceLabel: "Admissions email",
      });
    }
    for (let i = 1; i <= 4; i++) {
      await addApp({
        suffix: `EM-D${i}`,
        gradeId: i <= 2 ? playgroup.id : pp2.id,
        intakeId: testIntake.id,
        stage: i <= 2 ? "enrolled" : "contacted", // 2 enrolled in Playgroup (NO places set!)
        ownerId: hoa.id,
        channel: "email",
        sourceLabel: "Direct email",
      });
    }
    // QR code (8 total): 8 "Banner, Ngong Road" -> stays visible!
    const qrRefs: Array<{ fam: typeof families.$inferSelect; app: typeof applications.$inferSelect }> = [];
    for (let i = 1; i <= 8; i++) {
      const res = await addApp({
        suffix: `QR-${i}`,
        gradeId: pp2.id,
        intakeId: testIntake.id,
        stage: "contacted",
        ownerId: hoa.id,
        channel: "qr_code",
        sourceLabel: "Banner, Ngong Road",
      });
      qrRefs.push(res);
    }

    // Item 3: 3 overdue follow-up tasks across 2 children (2 on QR-1, 1 on QR-2)
    await db.insert(tasks).values([
      {
        familyId: qrRefs[0].fam.id,
        applicationId: qrRefs[0].app.id,
        type: "call",
        title: "Oldest task",
        dueAt: new Date(Date.now() - 3 * 86_400_000),
        ownerId: hoa.id,
        status: "open",
        taskKind: "manual",
      },
      {
        familyId: qrRefs[1].fam.id,
        applicationId: qrRefs[1].app.id,
        type: "call",
        title: "Middle task",
        dueAt: new Date(Date.now() - 2 * 86_400_000),
        ownerId: hoa.id,
        status: "open",
        taskKind: "manual",
      },
      {
        familyId: qrRefs[0].fam.id,
        applicationId: qrRefs[0].app.id,
        type: "call",
        title: "Newest overdue task",
        dueAt: new Date(Date.now() - 1 * 86_400_000),
        ownerId: hoa.id,
        status: "open",
        taskKind: "manual",
      },
    ]);

    // ALSO: 1 Lost application with NO intake chosen (checks Dashboard vs Pipeline parity)
    await addApp({
      suffix: "NOINT-LOST",
      gradeId: pp1.id,
      intakeId: null,
      stage: "lost",
      ownerId: hoa.id,
      channel: "website",
      sourceLabel: "Website form",
    });

    // Check Item 2 + ALSO (Unassigned + deactivated officer)
    const hoaDash = await getDashboardData(hoa, { intakeId: testIntake.id, skipMaintenance: true });
    const unassignedRow = hoaDash.officers?.find((o) => o.ownerId === "unassigned");
    assert.ok(unassignedRow, "Officers table must include Unassigned row when open apps have no owner");
    assert.equal(unassignedRow.name, "Unassigned");
    assert.equal(unassignedRow.openCount, 1);
    assert.ok(unassignedRow.openHref?.includes("owner=unassigned"));

    const deactRow = hoaDash.officers?.find((o) => o.ownerId === deactUser.id);
    assert.ok(deactRow, "Deactivated officer with open apps must appear in Officers table");
    assert.equal(deactRow.name, "Former Officer (deactivated)");

    // Check Item 3 (3 overdue tasks for 2 children, oldest first)
    assert.equal(hoaDash.summary.overdueFollowUps, 3);
    const overdueList = await listOverdueFollowUpTasks({ intakeId: testIntake.id });
    assert.equal(overdueList.tasks.length, 3);
    assert.equal(overdueList.childCount, 2);
    assert.equal(overdueList.tasks[0].title, "Oldest task");
    assert.equal(overdueList.tasks[1].title, "Middle task");
    assert.equal(overdueList.tasks[2].title, "Newest overdue task");

    // Check Item 9 + Part A #2 (Places with no capacity set excluded from section totals + tracked/untracked drill-downs)
    const preRow = hoaDash.placesLeft?.rows.find((p) => p.name === "Pre-school");
    assert.ok(preRow);
    assert.equal(preRow.places, 20, "Pre-school total places = PP1 (10) + PP2 (10)");
    assert.equal(preRow.taken, 4, "Pre-school taken must exclude the 2 in Playgroup (no places set)");
    assert.equal(preRow.left, 16, "Pre-school left must be 16 of 20, NOT 14 of 20");
    assert.equal(preRow.untrackedTaken, 2);
    assert.equal(preRow.untrackedNote, "2 taken in grades with no places set");
    assert.ok(preRow.href?.includes("capacity=tracked"), "Section Taken link must filter to tracked grades only");
    assert.ok(preRow.untrackedHref?.includes("capacity=untracked"), "Untracked note must link to untracked grades");

    const trackedTakenList = await listFamilies(
      { intakeId: testIntake.id, sectionId: preSec.id, stage: "taken", capacityState: "tracked" },
      hoa
    );
    assert.equal(trackedTakenList.length, 4, "Tracked Taken drill-down must return only the 4 children in grades with places set");

    const untrackedTakenList = await listFamilies(
      { intakeId: testIntake.id, sectionId: preSec.id, stage: "taken", capacityState: "untracked" },
      hoa
    );
    assert.equal(untrackedTakenList.length, 2, "Untracked Taken drill-down must return only the 2 children in grades with no places set");

    const faith = await getTestActor("faith.achieng@mec-test.local");
    const faithPlacesDash = await getDashboardData(faith, { intakeId: testIntake.id, skipMaintenance: true });
    const faithPreRow = faithPlacesDash.placesLeft?.rows.find((p) => p.name === "Pre-school");
    assert.equal(faithPreRow?.href, null, "Officer must not get clickable Taken link");
    assert.equal(faithPreRow?.untrackedHref, null, "Officer must not get clickable untracked link");

    const preGradeDash = await getDashboardData(hoa, {
      intakeId: testIntake.id,
      sectionId: preSec.id,
      skipMaintenance: true,
    });
    const pgRow = preGradeDash.placesLeft?.rows.find((p) => p.id === playgroup.id);
    assert.equal(pgRow?.displayLeft, "— (no capacity set)");
    assert.equal(pgRow?.shortDisplayLeft, "Not set");

    // Check Item 8b (Campaigns suppressed WITHIN each first source & hidden rows listed last)
    const mktDash = await getDashboardData(marketing, { intakeId: testIntake.id, skipMaintenance: true });
    assert.ok(mktDash.campaigns && mktDash.campaigns.length === 3);
    const campBanner = mktDash.campaigns.find((c) => c.label === "Banner, Ngong Road");
    const campAdmEmail = mktDash.campaigns.find((c) => c.label === "Admissions email");
    const campDirEmail = mktDash.campaigns.find((c) => c.label === "Direct email");
    assert.equal(campBanner?.enquiries, 8, "QR Banner (8) is not suppressed");
    assert.equal(campDirEmail?.enquiries, null);
    assert.equal(campDirEmail?.displayEnquiries, "< 5");
    assert.equal(campAdmEmail?.enquiries, null, "Admissions email (8) MUST be complementary-hidden within Email (12) so 12 - 8 cannot reveal 4!");
    assert.equal(campAdmEmail?.displayEnquiries, "Hidden");
    // Hidden rows listed last
    assert.equal(mktDash.campaigns[0].label, "Banner, Ngong Road", "Visible campaign must be listed before hidden campaigns");

    // Check Item 8c (Leadership gets exact grade-level Places left)
    const leadGradeDash = await getDashboardData(leadership, {
      intakeId: testIntake.id,
      sectionId: preSec.id,
      skipMaintenance: true,
    });
    const leadPp1 = leadGradeDash.placesLeft?.rows.find((p) => p.id === pp1.id);
    assert.equal(leadPp1?.taken, 4);
    assert.equal(leadPp1?.left, 6);
    assert.equal(leadPp1?.suppressed, null);

    // Check ALSO: Dashboard and Pipeline noIntakeCount match exactly
    const pipeData = await getPipelineData(hoa, { intakeId: testIntake.id });
    assert.equal(hoaDash.summary.noIntakeCount, pipeData.noIntakeCount);
  } finally {
    for (const fid of createdFamilyIds) {
      await db.delete(families).where(eq(families.id, fid));
    }
    await db.delete(users).where(eq(users.id, deactUser.id));
    await db.delete(capacities).where(eq(capacities.intakeId, testIntake.id));
    await db.delete(intakes).where(eq(intakes.id, testIntake.id));
  }
});

test("Milestone 5 Part A items 3 & 5: all-1 small sources/campaigns collapse into 'Other sources' / 'Other campaign labels', and PDF keeps tables <= 12 rows on one page", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");

  const [smallIntake] = await db
    .insert(intakes)
    .values({ name: "M5 Part A All-1 Intake", year: 2098, term: 1, isActive: true })
    .onConflictDoUpdate({
      target: [intakes.year, intakes.term],
      set: { name: "M5 Part A All-1 Intake", isActive: true },
    })
    .returning();

  const [sec] = await db.select().from(sections).limit(1);
  const [grade] = await db.select().from(grades).where(eq(grades.sectionId, sec.id)).limit(1);

  const tag = `${Math.floor(1000 + Math.random() * 8999)}`;
  const createdFamilyIds: string[] = [];

  const fourRows: Array<{
    channel: "website" | "telephone" | "email" | "qr_code";
    label: string;
  }> = [
    { channel: "website", label: "Website form" },
    { channel: "telephone", label: "Telephone" },
    { channel: "email", label: "Admissions email" },
    { channel: "qr_code", label: "Banner, Ngong Road" },
  ];

  try {
    for (let i = 0; i < fourRows.length; i++) {
      const r = fourRows[i];
      const [fam] = await db
        .insert(families)
        .values({ displayName: `AllOne ${tag} ${i}`, ownerId: hoa.id, createdBy: admin.id })
        .returning();
      createdFamilyIds.push(fam.id);
      const [g] = await db
        .insert(guardians)
        .values({
          familyId: fam.id,
          name: `AllOne Parent ${i}`,
          relationship: "Parent",
          phonePrimary: `+254796${tag}0${i}`,
        })
        .returning();
      await db.update(families).set({ primaryGuardianId: g.id }).where(eq(families.id, fam.id));
      const [ch] = await db
        .insert(children)
        .values({ familyId: fam.id, name: `AllOne Child ${i}` })
        .returning();
      await db.insert(applications).values({
        reference: `ALLONE-${tag}-${i}`,
        familyId: fam.id,
        childId: ch.id,
        sectionId: sec.id,
        gradeId: grade.id,
        intakeId: smallIntake.id,
        stage: "new",
        ownerId: hoa.id,
        firstChannel: r.channel,
        firstSourceLabel: r.label,
        createdBy: admin.id,
      });
    }

    // Part A #3: 4 sources of 1 each (total = 4) -> collapsed into ONE "Other sources" row with total 4 (plus any 0-count sources)
    const leadDash = await getDashboardData(leadership, { intakeId: smallIntake.id, skipMaintenance: true });
    assert.equal(leadDash.summary.enquiries, 4);
    const nonZeroLeadSources = leadDash.sources.filter((s) => s.enquiries === null || s.enquiries > 0);
    assert.equal(nonZeroLeadSources.length, 1);
    assert.equal(nonZeroLeadSources[0].label, "Other sources");
    assert.equal(nonZeroLeadSources[0].enquiries, 4);
    assert.equal(nonZeroLeadSources[0].displayEnquiries, "4");

    const mktDash = await getDashboardData(marketing, { intakeId: smallIntake.id, skipMaintenance: true });
    const nonZeroMktSources = mktDash.sources.filter((s) => s.enquiries === null || s.enquiries > 0);
    assert.equal(nonZeroMktSources.length, 1);
    assert.equal(nonZeroMktSources[0].label, "Other sources");
    assert.equal(mktDash.campaigns?.length, 1);
    assert.equal(mktDash.campaigns?.[0].label, "Other campaign labels");
    assert.equal(mktDash.campaigns?.[0].displayEnquiries, "4");

    // Verify Excel export for Marketing also contains the collapsed rows and no individual "< 5" rows
    const mktXlsx = await exportDashboardReport(marketing, { format: "xlsx", intakeId: smallIntake.id });
    const wbMkt = new ExcelJS.Workbook();
    await wbMkt.xlsx.load(mktXlsx.buffer as unknown as ArrayBuffer);
    const srcSheet = wbMkt.getWorksheet("Where they come from");
    assert.ok(srcSheet);
    let foundOtherSources = false;
    srcSheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      assert.notEqual(row.getCell(2).value, "< 5", "Individual < 5 rows must be collapsed");
      if (row.getCell(1).value === "Other sources") {
        assert.equal(row.getCell(2).value, 4);
        foundOtherSources = true;
      }
    });
    assert.ok(foundOtherSources, "Excel export must include collapsed 'Other sources' row with total 4");

    // Part A #5: PDF keeps "Where they come from" (<= 12 rows) completely together on a single page
    // Add 8 weeks of enquiries + all 6 sources in an intake to force multi-page PDF layout
    const allChannels: Array<"website" | "telephone" | "email" | "walk_in" | "referral" | "qr_code"> = [
      "website",
      "telephone",
      "email",
      "walk_in",
      "referral",
      "qr_code",
    ];
    for (let w = 0; w < 8; w++) {
      const chKey = allChannels[w % allChannels.length];
      const dt = new Date(Date.now() - w * 7 * 86_400_000);
      const [fam] = await db
        .insert(families)
        .values({ displayName: `PdfWk ${tag} ${w}`, ownerId: hoa.id, createdBy: admin.id, createdAt: dt })
        .returning();
      createdFamilyIds.push(fam.id);
      const [ch] = await db
        .insert(children)
        .values({ familyId: fam.id, name: `PdfWk Child ${w}` })
        .returning();
      await db.insert(applications).values({
        reference: `PDFWK-${tag}-${w}`,
        familyId: fam.id,
        childId: ch.id,
        sectionId: sec.id,
        gradeId: grade.id,
        intakeId: smallIntake.id,
        stage: "contacted",
        ownerId: hoa.id,
        firstChannel: chKey,
        firstSourceLabel: chKey,
        createdBy: admin.id,
        createdAt: dt,
      });
    }

    const pdfRes = await exportDashboardReport(hoa, { format: "pdf", intakeId: smallIntake.id });
    // Inflate all FlateDecode streams in the PDF, decode PDFKit hex/literal text, and verify
    // "Where they come from" + all 6 source rows appear in the SAME page stream.
    const decodePdfStream = (streamText: string): string => {
      const parts: string[] = [];
      const hexRegex = /<([0-9a-fA-F]+)>/g;
      let hm: RegExpExecArray | null;
      while ((hm = hexRegex.exec(streamText)) !== null) {
        if (hm[1].length % 2 === 0) {
          parts.push(Buffer.from(hm[1], "hex").toString("latin1"));
        }
      }
      return streamText + "\n" + parts.join("");
    };
    const raw = pdfRes.buffer.toString("latin1");
    const pageTexts: string[] = [];
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match: RegExpExecArray | null;
    while ((match = streamRegex.exec(raw)) !== null) {
      const buf = Buffer.from(match[1], "latin1");
      try {
        const inflated = zlib.inflateSync(buf).toString("latin1");
        pageTexts.push(decodePdfStream(inflated));
      } catch {
        // non-flate stream (e.g. embedded PNG), ignore
      }
    }
    const sourcesPage = pageTexts.find((t) => t.includes("Where they come from"));
    assert.ok(sourcesPage, "PDF must contain 'Where they come from' section");
    for (const expectedRow of [
      "Website",
      "Telephone",
      "Email",
      "Walk-in or open day",
      "Referral",
      "QR code",
    ]) {
      assert.ok(
        sourcesPage.includes(expectedRow),
        `Expected '${expectedRow}' to stay on the SAME PDF page as 'Where they come from'`
      );
    }
  } finally {
    for (const fid of createdFamilyIds) {
      await db.delete(families).where(eq(families.id, fid));
    }
    await db.delete(intakes).where(eq(intakes.id, smallIntake.id));
  }
});
