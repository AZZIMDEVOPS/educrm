/**
 * Local-only demo data generator for Milestone 5 Dashboard charts.
 * STRICTLY REFUSES to run on staging/production or any non-localhost database.
 * Made-up data only.
 */
import "../src/db/load-env";
import { eq } from "drizzle-orm";
import { db } from "../src/db";
import {
  activities,
  applications,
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

const dbUrl = process.env.DATABASE_URL ?? "";
if (
  process.env.NODE_ENV === "production" ||
  (!dbUrl.includes("localhost") && !dbUrl.includes("127.0.0.1"))
) {
  console.error(
    "REFUSED: seed-dashboard-demo.ts may only run against a local development database."
  );
  process.exit(1);
}

const CHANNELS = [
  { channel: "website" as const, label: "Website form" },
  { channel: "website" as const, label: "Website form" },
  { channel: "telephone" as const, label: "Telephone" },
  { channel: "walk_in" as const, label: "Walk-in" },
  { channel: "open_day" as const, label: "Open day — Nov 2026" },
  { channel: "referral" as const, label: "Parent referral" },
  { channel: "email" as const, label: "Admissions email" },
  { channel: "qr_code" as const, label: "Banner, Ngong Road" },
];

const STAGES_POOL = [
  "new",
  "contacted",
  "qualified",
  "application_started",
  "application_complete",
  "interview_or_assessment",
  "offer_issued",
  "accepted",
  "enrolled",
  "waitlisted",
  "lost",
] as const;

const MAIN_PATH = [
  "new",
  "contacted",
  "qualified",
  "application_started",
  "application_complete",
  "interview_or_assessment",
  "offer_issued",
  "accepted",
  "enrolled",
] as const;

async function main() {
  const [defaultIntake] = await db
    .select()
    .from(intakes)
    .where(eq(intakes.isDefault, true))
    .limit(1);
  if (!defaultIntake) throw new Error("No default intake found.");

  const allSections = await db.select().from(sections);
  const allGrades = await db.select().from(grades);
  const allReasons = await db.select().from(lostReasons);
  const DEMO_OFFICER_EMAILS = [
    "faith.achieng@mec-test.local",
    "brian.kiptoo@mec-test.local",
    "kevin.mutiso@mec-test.local",
  ];
  const allOfficers = await db
    .select()
    .from(users)
    .where(eq(users.role, "admissions_officer"));
  const officers = DEMO_OFFICER_EMAILS.map((email) =>
    allOfficers.find((u) => u.email === email)
  ).filter((u): u is (typeof allOfficers)[number] => Boolean(u));

  if (officers.length === 0) throw new Error("No core demo admissions officers (Faith, Brian, Kevin) found.");

  // Check if demo batch already exists
  const existingDemo = await db
    .select({ id: families.id })
    .from(families)
    .where(eq(families.estate, "Demo Estate (M5)"))
    .limit(1);
  if (existingDemo.length > 0) {
    console.log("Demo dashboard data already exists locally. Skipping.");
    process.exit(0);
  }

  // Ensure capacities are populated for every grade in the default intake
  for (const g of allGrades) {
    await db
      .insert(capacities)
      .values({
        intakeId: defaultIntake.id,
        gradeId: g.id,
        places: 12,
        reserved: 0,
        enrolled: 0,
      })
      .onConflictDoNothing();
  }

  const now = Date.now();
  let created = 0;

  // Create 72 made-up families/applications spread over the last 8 weeks
  for (let i = 0; i < 72; i++) {
    const daysAgo = Math.floor((i * 55) / 72);
    const createdAt = new Date(now - daysAgo * 24 * 60 * 60 * 1000 - (i % 5) * 3600_000);
    const officer = officers[i % officers.length];
    const grade = allGrades[i % allGrades.length];
    const ch = CHANNELS[i % CHANNELS.length];

    // Weighted stage distribution
    let stage: (typeof STAGES_POOL)[number];
    if (i % 7 === 0) stage = "enrolled";
    else if (i % 9 === 0) stage = "accepted";
    else if (i % 11 === 0) stage = "offer_issued";
    else if (i % 5 === 0) stage = "lost";
    else if (i % 13 === 0) stage = "waitlisted";
    else stage = MAIN_PATH[i % 6];

    const [fam] = await db
      .insert(families)
      .values({
        displayName: `Demo Family ${i + 1}`,
        estate: "Demo Estate (M5)",
        ownerId: officer.id,
        createdBy: officer.id,
        createdAt,
        updatedAt: createdAt,
      })
      .returning();

    const [guard] = await db
      .insert(guardians)
      .values({
        familyId: fam.id,
        name: `Demo Parent ${i + 1}`,
        relationship: "Parent",
        phonePrimary: `+254788${String(100000 + i)}`,
        estate: "Demo Estate (M5)",
      })
      .returning();

    await db
      .update(families)
      .set({ primaryGuardianId: guard.id })
      .where(eq(families.id, fam.id));

    const [child] = await db
      .insert(children)
      .values({
        familyId: fam.id,
        name: `Demo Child ${i + 1}`,
      })
      .returning();

    const responseMins = 30 + ((i * 23) % 280);
    const responded = stage !== "new" || i % 2 === 0;
    const dueAt = new Date(createdAt.getTime() + 4 * 3600_000);
    const respondedAt = responded ? new Date(createdAt.getTime() + responseMins * 60_000) : null;
    const lostReason = stage === "lost" ? allReasons[i % allReasons.length] : null;
    const ref = `MEC-2027-D${String(i + 1).padStart(3, "0")}`;

    const [app] = await db
      .insert(applications)
      .values({
        reference: ref,
        familyId: fam.id,
        childId: child.id,
        sectionId: grade.sectionId,
        gradeId: grade.id,
        intakeId: i < 68 ? defaultIntake.id : null, // 4 with no intake chosen
        stage,
        ownerId: officer.id,
        firstChannel: ch.channel,
        firstSourceLabel: ch.label,
        firstResponseDueAt: dueAt,
        firstRespondedAt: respondedAt,
        firstResponseWorkingMins: responded ? responseMins : null,
        firstResponseStatus: "measured",
        lostReasonId: lostReason?.id ?? null,
        offerIssuedAt:
          stage === "offer_issued" || stage === "accepted" || stage === "enrolled"
            ? createdAt
            : null,
        offerExpiresAt:
          stage === "offer_issued" ? new Date(now + 7 * 24 * 3600_000) : null,
        admissionNumber: stage === "enrolled" ? `DEMO-SMIS-${i + 1}` : null,
        lastActivityAt: createdAt,
        createdBy: officer.id,
        createdAt,
        updatedAt: createdAt,
      })
      .returning();

    // Populate stage_changes up to reached stage
    const reachedIdx =
      stage === "lost"
        ? (i % 4) + 1
        : stage === "waitlisted"
          ? 3
          : Math.max(0, MAIN_PATH.indexOf(stage as (typeof MAIN_PATH)[number]));

    for (let s = 0; s <= reachedIdx; s++) {
      await db.insert(stageChanges).values({
        applicationId: app.id,
        fromStage: s === 0 ? null : MAIN_PATH[s - 1],
        toStage: MAIN_PATH[s],
        changedBy: officer.id,
        reason: "Demo progression",
        createdAt,
      });
    }
    if (stage === "lost" || stage === "waitlisted") {
      await db.insert(stageChanges).values({
        applicationId: app.id,
        fromStage: MAIN_PATH[reachedIdx],
        toStage: stage,
        changedBy: officer.id,
        reason: lostReason?.label ?? "Waitlisted",
        createdAt,
      });
    }

    await db.insert(activities).values({
      familyId: fam.id,
      applicationId: app.id,
      type: ch.channel === "telephone" ? "call" : "note",
      direction: "inbound",
      summary: `Demo enquiry for Demo Child ${i + 1} (${ch.label})`,
      createdBy: officer.id,
      createdAt,
    });

    // Add an open next step for open/waitlisted applications (a few overdue)
    if (stage !== "enrolled" && stage !== "lost") {
      const isOverdue = i % 10 === 0;
      await db.insert(tasks).values({
        familyId: fam.id,
        applicationId: app.id,
        type: "call",
        title: `Follow up with Demo Parent ${i + 1}`,
        dueAt: new Date(now + (isOverdue ? -2 : 2) * 24 * 3600_000),
        ownerId: officer.id,
        status: "open",
        taskKind: "manual",
      });
    }

    created += 1;
  }

  console.log(`Seeded ${created} made-up demo applications locally across ${allSections.length} sections.`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
