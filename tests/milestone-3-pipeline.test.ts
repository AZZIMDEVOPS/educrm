import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../src/db";
import {
  activities,
  applications,
  assessmentResults,
  capacities,
  documentTypes,
  families,
  grades,
  intakes,
  lostReasons,
  sections,
  systemSettings,
  tasks,
  users,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";
import {
  reviewDocument,
  uploadApplicationDocument,
} from "../src/server/services/document-service";
import { ForbiddenError } from "../src/server/services/family-service";
import {
  getPipelineData,
  InvalidFilterError,
} from "../src/server/services/pipeline-service";
import {
  extendOffer,
  moveApplicationStage,
  processExpiredOffers,
  reopenApplication,
  sendOfferExpiryReminders,
  StageRuleError,
  updateChildApplicationDetails,
  updateDocumentTypeRule,
  updateGradeCapacity,
} from "../src/server/services/stage-service";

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

function futureDateIso(days = 7): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

test("Milestone 3: single-step stage rules, pre-school report forms exemption, not-admitted block, capacity, OnlineSMIS, and backward moves", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const officerA = await getTestActor("faith.achieng@mec-test.local");

  const [defaultIntake] = await db
    .select()
    .from(intakes)
    .where(eq(intakes.isDefault, true))
    .limit(1);
  assert.ok(defaultIntake);

  const [preSchoolSec] = await db
    .select()
    .from(sections)
    .where(eq(sections.slug, "pre-school"))
    .limit(1);
  const [primarySec] = await db
    .select()
    .from(sections)
    .where(eq(sections.slug, "primary"))
    .limit(1);

  const [pp1Grade] = await db
    .select()
    .from(grades)
    .where(and(eq(grades.sectionId, preSchoolSec.id), eq(grades.name, "PP1")))
    .limit(1);
  const [grade4] = await db
    .select()
    .from(grades)
    .where(and(eq(grades.sectionId, primarySec.id), eq(grades.name, "Grade 4")))
    .limit(1);

  const allDocTypes = await db.select().from(documentTypes);
  const bySlug = new Map(allDocTypes.map((d) => [d.slug, d]));
  const birthCert = bySlug.get("birth_certificate")!;
  const reportForms = bySlug.get("report_forms")!;
  const immunisation = bySlug.get("immunisation_record")!;
  const photo = bySlug.get("passport_photo")!;

  // Ensure capacity is generous for PP1 and Grade 4 initially
  await updateGradeCapacity({
    intakeId: defaultIntake.id,
    gradeId: pp1Grade.id,
    places: 20,
    actor: hoa,
  });
  await updateGradeCapacity({
    intakeId: defaultIntake.id,
    gradeId: grade4.id,
    places: 20,
    actor: hoa,
  });

  // 1. Pre-school enquiry (starts at New via website channel)
  const preEnq = await createEnquiry(
    {
      channel: "website",
      phone: "+254791000101",
      guardianName: "Pipeline PreSchool Parent",
      childName: "Amani PreSchool",
      gradeId: pp1Grade.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  // Assign to officerA
  await db
    .update(families)
    .set({ ownerId: officerA.id })
    .where(eq(families.id, preEnq.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerA.id })
    .where(eq(applications.id, preEnq.applicationId));

  // Skipping stages is rejected (new -> qualified)
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "qualified",
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "STAGE_SKIP_NOT_ALLOWED"
  );

  // Waitlist before Qualified is rejected
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "waitlisted",
        actor: officerA,
      }),
    StageRuleError
  );

  // Move New -> Contacted -> Qualified -> Application started -> Application complete
  await moveApplicationStage({ applicationId: preEnq.applicationId, toStage: "contacted", actor: officerA });
  await moveApplicationStage({ applicationId: preEnq.applicationId, toStage: "qualified", actor: officerA });
  await moveApplicationStage({ applicationId: preEnq.applicationId, toStage: "application_started", actor: officerA });
  await moveApplicationStage({ applicationId: preEnq.applicationId, toStage: "application_complete", actor: officerA });

  // Interview or assessment fails before Birth certificate is uploaded
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "interview_or_assessment",
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.message.toLowerCase().includes("birth certificate")
  );

  // Upload ONLY Birth certificate (NO Report forms!) -> succeeds for Pre-school because Report forms is exempt!
  const bcDoc = await uploadApplicationDocument({
    familyId: preEnq.familyId,
    applicationId: preEnq.applicationId,
    documentTypeId: birthCert.id,
    originalFilename: "amani-bc.pdf",
    buffer: VALID_PDF,
    actor: officerA,
  });

  await moveApplicationStage({
    applicationId: preEnq.applicationId,
    toStage: "interview_or_assessment",
    actor: officerA,
  });

  // 2. Primary enquiry MUST upload Report forms before Interview or assessment
  const priEnq = await createEnquiry(
    {
      channel: "telephone",
      phone: "+254791000102",
      guardianName: "Pipeline Primary Parent",
      childName: "Baraka Primary",
      gradeId: grade4.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await moveApplicationStage({ applicationId: priEnq.applicationId, toStage: "qualified", actor: admin });
  await moveApplicationStage({ applicationId: priEnq.applicationId, toStage: "application_started", actor: admin });
  await moveApplicationStage({ applicationId: priEnq.applicationId, toStage: "application_complete", actor: admin });
  await uploadApplicationDocument({
    familyId: priEnq.familyId,
    applicationId: priEnq.applicationId,
    documentTypeId: birthCert.id,
    originalFilename: "baraka-bc.pdf",
    buffer: VALID_PDF,
    actor: admin,
  });
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: priEnq.applicationId,
        toStage: "interview_or_assessment",
        actor: admin,
      }),
    (err: unknown) => err instanceof StageRuleError && err.message.toLowerCase().includes("report forms")
  );

  // 3. Offer issued rules on Pre-school child:
  // Fails without assessment
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "offer_issued",
        offerExpiresAt: futureDateIso(7),
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "MISSING_ASSESSMENT"
  );

  // Insert a 'not_admitted' assessment -> MUST block even Super Admin (no override)
  const [preAppRow] = await db
    .select({ childId: applications.childId })
    .from(applications)
    .where(eq(applications.id, preEnq.applicationId))
    .limit(1);
  await db.insert(assessmentResults).values({
    applicationId: preEnq.applicationId,
    childId: preAppRow.childId,
    areas: { Literacy: "2/5" },
    recommendation: "not_admitted",
    assessorId: hoa.id,
  });

  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "offer_issued",
        offerExpiresAt: futureDateIso(7),
        actor: admin,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "ASSESSMENT_NOT_ADMITTED"
  );

  // Newer assessment with 'admit' unblocks the assessment rule
  await new Promise((r) => setTimeout(r, 15));
  await db.insert(assessmentResults).values({
    applicationId: preEnq.applicationId,
    childId: preAppRow.childId,
    areas: { Literacy: "5/5" },
    recommendation: "admit",
    assessorId: hoa.id,
  });

  // Still fails because Birth certificate is only uploaded (pending), not verified!
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "offer_issued",
        offerExpiresAt: futureDateIso(7),
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "MISSING_VERIFIED_DOCUMENT"
  );

  // Verify Birth certificate, upload & verify Immunisation record and Passport photo
  await reviewDocument({ documentId: bcDoc.id, decision: "verified", actor: officerA });
  const immDoc = await uploadApplicationDocument({
    familyId: preEnq.familyId,
    applicationId: preEnq.applicationId,
    documentTypeId: immunisation.id,
    originalFilename: "amani-imm.pdf",
    buffer: VALID_PDF,
    actor: officerA,
  });
  await reviewDocument({ documentId: immDoc.id, decision: "verified", actor: officerA });
  const phDoc = await uploadApplicationDocument({
    familyId: preEnq.familyId,
    applicationId: preEnq.applicationId,
    documentTypeId: photo.id,
    originalFilename: "amani-photo.pdf",
    buffer: VALID_PDF,
    actor: officerA,
  });
  await reviewDocument({ documentId: phDoc.id, decision: "verified", actor: officerA });

  // Ensure PP1 has capacity headroom across repeated runs on mec_one_test
  await db.execute(
    sql`UPDATE capacities SET places = GREATEST(places, reserved + enrolled + 5) WHERE intake_id = ${defaultIntake.id} AND grade_id = ${pp1Grade.id}`
  );

  // Issue offer -> succeeds and reserves 1 place
  const offerRes = await moveApplicationStage({
    applicationId: preEnq.applicationId,
    toStage: "offer_issued",
    offerExpiresAt: futureDateIso(7),
    actor: officerA,
  });
  assert.equal(offerRes.toStage, "offer_issued");
  assert.ok(offerRes.capacity && offerRes.capacity.reserved >= 1);

  // Officer CANNOT move backward
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "interview_or_assessment",
        reason: "Trying to go back",
        actor: officerA,
      }),
    ForbiddenError
  );

  // HoA cannot move backward without a reason
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "interview_or_assessment",
        reason: "   ",
        actor: hoa,
      }),
    StageRuleError
  );

  // Accept offer
  const accRes = await moveApplicationStage({
    applicationId: preEnq.applicationId,
    toStage: "accepted",
    acceptanceMethod: "Signed offer letter",
    acceptanceFeePaid: true,
    actor: officerA,
  });
  assert.equal(accRes.toStage, "accepted");

  // Enrol: configure OnlineSMIS pattern temporarily and test validation
  await db
    .insert(systemSettings)
    .values({ key: "admission_number_pattern", value: "^MEC-\\d{4}$" })
    .onConflictDoUpdate({
      target: systemSettings.key,
      set: { value: "^MEC-\\d{4}$" },
    });

  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: preEnq.applicationId,
        toStage: "enrolled",
        admissionNumber: "INVALID-1",
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "INVALID_ADMISSION_NUMBER"
  );

  const uniqueAdm = `MEC-${String(Math.floor(1000 + Math.random() * 8999))}`;
  const enrRes = await moveApplicationStage({
    applicationId: preEnq.applicationId,
    toStage: "enrolled",
    admissionNumber: uniqueAdm,
    actor: officerA,
  });
  assert.equal(enrRes.toStage, "enrolled");
  assert.ok(enrRes.capacity && enrRes.capacity.enrolled >= 1);

  // HoA moves back from Enrolled -> Accepted (clears admissionNumber, moves place back to reserved)
  const backRes = await moveApplicationStage({
    applicationId: preEnq.applicationId,
    toStage: "accepted",
    reason: "Wrong OnlineSMIS number entered",
    actor: hoa,
  });
  assert.equal(backRes.toStage, "accepted");
  const [afterBack] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, preEnq.applicationId))
    .limit(1);
  assert.equal(afterBack.admissionNumber, null);

  // Reset admission_number_pattern to empty so other tests aren't affected
  await db
    .update(systemSettings)
    .set({ value: "" })
    .where(eq(systemSettings.key, "admission_number_pattern"));

  // Confirm document rule setting is configurable
  const updatedRule = await updateDocumentTypeRule({
    documentTypeId: reportForms.id,
    requiredBeforeStage: "interview_or_assessment",
    exemptSectionSlugs: ["pre-school"],
    actor: hoa,
  });
  assert.deepEqual(updatedRule.exemptSectionSlugs, ["pre-school"]);
});

test("Milestone 3: capacity full blocks offers, lower capacity warns & blocks without removing anyone, expired offers auto-release & extend, waitlist prompt, lost & reopen, closed_duplicate excluded, and RBAC", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const officerA = await getTestActor("faith.achieng@mec-test.local");
  const officerB = await getTestActor("brian.kiptoo@mec-test.local");
  const frontOffice = await getTestActor("reception@mec-test.local");
  const marketing = await getTestActor("marketing@mec-test.local");
  const leadership = await getTestActor("leadership@mec-test.local");

  const [defaultIntake] = await db
    .select()
    .from(intakes)
    .where(eq(intakes.isDefault, true))
    .limit(1);
  const [grade5] = await db
    .select()
    .from(grades)
    .where(eq(grades.name, "Grade 5"))
    .limit(1);

  // Clear any prior test applications in Grade 5 so this test is repeatable
  await db
    .update(applications)
    .set({ stage: "closed_duplicate", waitlistPosition: null })
    .where(and(eq(applications.intakeId, defaultIntake.id), eq(applications.gradeId, grade5.id)));

  // Set Grade 5 capacity to 1 place
  await updateGradeCapacity({
    intakeId: defaultIntake.id,
    gradeId: grade5.id,
    places: 1,
    actor: hoa,
  });

  const allDocTypes = await db.select().from(documentTypes);
  const [otherReason] = await db
    .select()
    .from(lostReasons)
    .where(eq(lostReasons.slug, "other"))
    .limit(1);
  const [feesReason] = await db
    .select()
    .from(lostReasons)
    .where(eq(lostReasons.slug, "fees"))
    .limit(1);

  async function prepChildReadyForOffer(phone: string, childName: string) {
    const enq = await createEnquiry(
      {
        channel: "telephone",
        phone,
        guardianName: `${childName} Parent`,
        childName,
        gradeId: grade5.id,
        intakeId: defaultIntake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    await db
      .update(families)
      .set({ ownerId: officerA.id })
      .where(eq(families.id, enq.familyId));
    await db
      .update(applications)
      .set({ ownerId: officerA.id })
      .where(eq(applications.id, enq.applicationId));

    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "qualified", actor: officerA });
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "application_started", actor: officerA });
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "application_complete", actor: officerA });

    for (const dt of allDocTypes) {
      const d = await uploadApplicationDocument({
        familyId: enq.familyId,
        applicationId: enq.applicationId,
        documentTypeId: dt.id,
        originalFilename: `${dt.slug}.pdf`,
        buffer: VALID_PDF,
        actor: officerA,
      });
      await reviewDocument({ documentId: d.id, decision: "verified", actor: officerA });
    }
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "interview_or_assessment", actor: officerA });
    const [appRow] = await db
      .select({ childId: applications.childId })
      .from(applications)
      .where(eq(applications.id, enq.applicationId))
      .limit(1);
    await db.insert(assessmentResults).values({
      applicationId: enq.applicationId,
      childId: appRow.childId,
      areas: { Literacy: "4/5" },
      recommendation: "admit",
      assessorId: hoa.id,
    });
    return enq;
  }

  const child1 = await prepChildReadyForOffer("+254791000201", "Grade5 Child One");
  const child2 = await prepChildReadyForOffer("+254791000202", "Grade5 Child Two");

  // Child 1 takes the only place in Grade 5
  const offer1 = await moveApplicationStage({
    applicationId: child1.applicationId,
    toStage: "offer_issued",
    offerExpiresAt: futureDateIso(5),
    actor: officerA,
  });
  assert.equal(offer1.capacity?.available, 0);

  // Child 2 is refused because Grade 5 is full
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: child2.applicationId,
        toStage: "offer_issued",
        offerExpiresAt: futureDateIso(5),
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "GRADE_FULL"
  );

  // Move Child 2 to Waitlisted (#1)
  const wl2 = await moveApplicationStage({
    applicationId: child2.applicationId,
    toStage: "waitlisted",
    actor: officerA,
  });
  assert.equal(wl2.waitlistPosition, 1);

  // Lower capacity to 0 while Child 1 holds 1 place -> warns, removes nobody, blocks new offers
  const capWarn = await updateGradeCapacity({
    intakeId: defaultIntake.id,
    gradeId: grade5.id,
    places: 0,
    actor: hoa,
  });
  assert.ok(capWarn.warning && capWarn.warning.includes("blocked"));
  assert.equal(capWarn.capacity.reserved, 1);
  assert.equal(capWarn.capacity.overCapacity, true);

  // Restore capacity to 1 for expiry test
  await updateGradeCapacity({
    intakeId: defaultIntake.id,
    gradeId: grade5.id,
    places: 1,
    actor: hoa,
  });

  // Simulate Child 1's offer expiring in the past -> processExpiredOffers releases place automatically
  await db
    .update(applications)
    .set({ offerExpiresAt: new Date(Date.now() - 60 * 60 * 1000) })
    .where(eq(applications.id, child1.applicationId));

  const expRes = await processExpiredOffers();
  assert.ok(expRes.lapsedApplicationIds.includes(child1.applicationId));

  // Running processExpiredOffers a second time creates no duplicate tasks or history entries
  const lapseTasksBefore = await db
    .select()
    .from(tasks)
    .where(eq(tasks.applicationId, child1.applicationId));
  const lapseActsBefore = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, child1.applicationId));

  const expRes2 = await processExpiredOffers();
  assert.equal(expRes2.lapsedApplicationIds.includes(child1.applicationId), false);

  const lapseTasksAfter = await db
    .select()
    .from(tasks)
    .where(eq(tasks.applicationId, child1.applicationId));
  const lapseActsAfter = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, child1.applicationId));
  assert.equal(lapseTasksAfter.length, lapseTasksBefore.length);
  assert.equal(lapseActsAfter.length, lapseActsBefore.length);

  const [capAfterExpiry] = await db
    .select()
    .from(capacities)
    .where(and(eq(capacities.intakeId, defaultIntake.id), eq(capacities.gradeId, grade5.id)))
    .limit(1);
  assert.equal(capAfterExpiry.reserved, 0);

  // Lapsed offer cannot be accepted directly
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: child1.applicationId,
        toStage: "accepted",
        acceptanceMethod: "Email confirmation",
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "OFFER_LAPSED"
  );

  // Owner notified via task ("Extend the offer or close as Lost")
  const lapseTasks = await db
    .select()
    .from(tasks)
    .where(eq(tasks.applicationId, child1.applicationId));
  assert.ok(lapseTasks.some((t) => t.title.includes("Extend the offer or close as Lost")));

  // Extend lapsed offer -> re-reserves the 1 place (passing waitlistBypassReason since Child 2 is waitlisted)
  const extRes = await extendOffer({
    applicationId: child1.applicationId,
    offerExpiresAt: futureDateIso(7),
    waitlistBypassReason: "Parent confirmed fee transfer in progress",
    actor: officerA,
  });
  assert.equal(extRes.wasLapsed, true);
  assert.equal(extRes.capacity?.reserved, 1);

  // Lost with 'Other' requires a note
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: child1.applicationId,
        toStage: "lost",
        lostReasonId: otherReason.id,
        lostReasonNote: "",
        actor: officerA,
      }),
    StageRuleError
  );

  // Mark Child 1 as Lost (Fees) -> releases place and returns waitlistPrompt naming Child 2!
  const lost1 = await moveApplicationStage({
    applicationId: child1.applicationId,
    toStage: "lost",
    lostReasonId: feesReason.id,
    actor: officerA,
  });
  assert.equal(lost1.toStage, "lost");
  assert.equal(lost1.waitlistPrompt?.applicationId, child2.applicationId);

  // Reopen Child 2 from Waitlisted -> restores to interview_or_assessment
  const reopen2 = await reopenApplication({
    applicationId: child2.applicationId,
    actor: officerA,
  });
  assert.equal(reopen2.toStage, "interview_or_assessment");

  // Reopen Child 1 from Lost -> capped at interview_or_assessment (not directly offer_issued)
  const reopen1 = await reopenApplication({
    applicationId: child1.applicationId,
    actor: officerA,
  });
  assert.equal(reopen1.toStage, "interview_or_assessment");

  // Mark a separate application as closed_duplicate -> must NOT appear in getPipelineData
  await db
    .update(applications)
    .set({ stage: "closed_duplicate" })
    .where(eq(applications.id, child1.applicationId));

  const pipeData = await getPipelineData(admin, { intakeId: defaultIntake.id });
  const allReturnedIds = [
    ...pipeData.allMainCards.map((c) => c.applicationId),
    ...pipeData.waitlisted.map((c) => c.applicationId),
    ...pipeData.lost.map((c) => c.applicationId),
  ];
  assert.equal(allReturnedIds.includes(child1.applicationId), false);

  // Role permissions check:
  // Officer B cannot move Officer A's application
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: child2.applicationId,
        toStage: "waitlisted",
        actor: officerB,
      }),
    ForbiddenError
  );

  // Front Office, Marketing, and Leadership get 403 on Pipeline, Stage Move, Child Edit, Extend Offer, and Reopen
  for (const denied of [frontOffice, marketing, leadership]) {
    await assert.rejects(() => getPipelineData(denied, {}), ForbiddenError);
    await assert.rejects(
      () =>
        moveApplicationStage({
          applicationId: child2.applicationId,
          toStage: "waitlisted",
          actor: denied,
        }),
      ForbiddenError
    );
    await assert.rejects(
      () =>
        updateChildApplicationDetails({
          applicationId: child2.applicationId,
          childName: "Blocked",
          actor: denied,
        }),
      ForbiddenError
    );
    await assert.rejects(
      () =>
        extendOffer({
          applicationId: child2.applicationId,
          offerExpiresAt: futureDateIso(5),
          actor: denied,
        }),
      ForbiddenError
    );
    await assert.rejects(
      () =>
        reopenApplication({
          applicationId: child2.applicationId,
          actor: denied,
        }),
      ForbiddenError
    );
  }
});

test("Milestone 3 review items 1-9, 13, 14: edit child + capacity sync, no-intake filter, phone search, case-insensitive admission numbers, strict acceptance validation, task close/reopen, waitlist task + privacy masking, bypass reason, invalid filter error, and 2-working-day reminder", async () => {
  const admin = await getTestActor("admin@mec-test.local");
  const hoa = await getTestActor("mercy.wambui@mec-test.local");
  const officerA = await getTestActor("faith.achieng@mec-test.local");
  const officerB = await getTestActor("brian.kiptoo@mec-test.local");

  const [defaultIntake] = await db
    .select()
    .from(intakes)
    .where(eq(intakes.isDefault, true))
    .limit(1);
  const [grade6] = await db.select().from(grades).where(eq(grades.name, "Grade 6")).limit(1);
  const [grade7] = await db.select().from(grades).where(eq(grades.name, "Grade 7")).limit(1);
  const allDocTypes = await db.select().from(documentTypes);
  const [feesReason] = await db
    .select()
    .from(lostReasons)
    .where(eq(lostReasons.slug, "fees"))
    .limit(1);

  // Clear any prior test applications in Grade 6 / Grade 7 so this test is repeatable
  await db
    .update(applications)
    .set({ stage: "closed_duplicate", waitlistPosition: null })
    .where(and(eq(applications.intakeId, defaultIntake.id), eq(applications.gradeId, grade6.id)));
  await db
    .update(applications)
    .set({ stage: "closed_duplicate", waitlistPosition: null })
    .where(and(eq(applications.intakeId, defaultIntake.id), eq(applications.gradeId, grade7.id)));

  await updateGradeCapacity({ intakeId: defaultIntake.id, gradeId: grade6.id, places: 1, actor: hoa });
  await updateGradeCapacity({ intakeId: defaultIntake.id, gradeId: grade7.id, places: 2, actor: hoa });

  // Item 13: Invalid owner UUID throws InvalidFilterError (not raw Postgres error)
  await assert.rejects(
    () => getPipelineData(admin, { ownerId: "not-a-uuid" }),
    InvalidFilterError
  );

  // Item 1 & Item 2: Enquiry with no intake & no grade -> visible under "not_chosen", counted in noIntakeCount, and editable!
  const noIntakeEnq = await createEnquiry(
    {
      channel: "telephone",
      phone: "0700 000 901",
      guardianName: "Phone Search Parent",
      childName: "NoIntake Child",
      gradeId: grade6.id,
      intakeId: defaultIntake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  // Clear intakeId & gradeId to simulate a public "Not sure yet" enquiry
  await db
    .update(applications)
    .set({
      gradeId: null,
      intakeId: null,
      gradeNotSure: true,
      intakeNotSure: true,
      ownerId: officerA.id,
    })
    .where(eq(applications.id, noIntakeEnq.applicationId));
  await db
    .update(families)
    .set({ ownerId: officerA.id })
    .where(eq(families.id, noIntakeEnq.familyId));

  // Item 2: Viewing Term 2, 2027 hides it but reports noIntakeCount >= 1; "not_chosen" shows it
  const termView = await getPipelineData(admin, { intakeId: defaultIntake.id });
  assert.ok(termView.noIntakeCount >= 1);
  assert.equal(
    termView.allMainCards.some((c) => c.applicationId === noIntakeEnq.applicationId),
    false
  );

  const notChosenView = await getPipelineData(admin, { intakeId: "not_chosen" });
  assert.equal(
    notChosenView.allMainCards.some((c) => c.applicationId === noIntakeEnq.applicationId),
    true
  );

  // Item 4: Phone search works with 0700000901, 0700 000 901, and +254700000901
  for (const phoneQ of ["0700000901", "0700 000 901", "+254700000901"]) {
    const res = await getPipelineData(admin, { intakeId: "all", q: phoneQ });
    assert.equal(
      res.allMainCards.some((c) => c.applicationId === noIntakeEnq.applicationId),
      true,
      `Expected phone search '${phoneQ}' to find NoIntake Child`
    );
  }

  // Item 1: Other officer cannot edit child; assigned officer CAN edit child & history records old -> new
  await assert.rejects(
    () =>
      updateChildApplicationDetails({
        applicationId: noIntakeEnq.applicationId,
        childName: "Hacked",
        actor: officerB,
      }),
    ForbiddenError
  );

  const editRes = await updateChildApplicationDetails({
    applicationId: noIntakeEnq.applicationId,
    childName: "NoIntake Child Renamed",
    currentSchool: "Nairobi Prep",
    gradeId: grade6.id,
    intakeId: defaultIntake.id,
    actor: officerA,
  });
  assert.ok(editRes.changes.some((c) => c.includes("NoIntake Child -> NoIntake Child Renamed")));
  assert.ok(editRes.changes.some((c) => c.includes("Grade:")));
  assert.ok(editRes.changes.some((c) => c.includes("Intake:")));

  const editActivities = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, noIntakeEnq.applicationId));
  assert.ok(editActivities.some((a) => a.summary.includes("Updated child details")));

  // Helper to prep an application to interview_or_assessment with docs verified + admit assessment
  async function prepReady(phone: string, childName: string, gradeId: string, owner: SessionUser) {
    const enq = await createEnquiry(
      {
        channel: "telephone",
        phone,
        guardianName: `${childName} Parent`,
        childName,
        gradeId,
        intakeId: defaultIntake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    await db.update(families).set({ ownerId: owner.id }).where(eq(families.id, enq.familyId));
    await db.update(applications).set({ ownerId: owner.id }).where(eq(applications.id, enq.applicationId));

    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "qualified", actor: owner });
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "application_started", actor: owner });
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "application_complete", actor: owner });
    for (const dt of allDocTypes) {
      const d = await uploadApplicationDocument({
        familyId: enq.familyId,
        applicationId: enq.applicationId,
        documentTypeId: dt.id,
        originalFilename: `${dt.slug}.pdf`,
        buffer: VALID_PDF,
        actor: owner,
      });
      await reviewDocument({ documentId: d.id, decision: "verified", actor: owner });
    }
    await moveApplicationStage({ applicationId: enq.applicationId, toStage: "interview_or_assessment", actor: owner });
    const [appRow] = await db
      .select({ childId: applications.childId })
      .from(applications)
      .where(eq(applications.id, enq.applicationId))
      .limit(1);
    await db.insert(assessmentResults).values({
      applicationId: enq.applicationId,
      childId: appRow.childId,
      areas: { Literacy: "5/5" },
      recommendation: "admit",
      assessorId: hoa.id,
    });
    return enq;
  }

  // Grade 6 has 1 place: Child A (owned by officerA) takes it; Child B (owned by officerB) waitlists at #1
  const g6ChildA = await prepReady("+254791000301", "G6 Offer Holder", grade6.id, officerA);
  const g6ChildB = await prepReady("+254791000302", "G6 Waitlisted OtherOfficer", grade6.id, officerB);

  await moveApplicationStage({
    applicationId: g6ChildA.applicationId,
    toStage: "offer_issued",
    offerExpiresAt: futureDateIso(7),
    actor: officerA,
  });
  await moveApplicationStage({
    applicationId: g6ChildB.applicationId,
    toStage: "waitlisted",
    actor: officerB,
  });

  // Item 1 + Item 8: Changing g6ChildA's grade from Grade 6 -> Grade 7 while holding a place:
  // - Releases Grade 6 place, reserves Grade 7 place
  // - Creates a deduplicated task for officerB (owner of g6ChildB)
  // - Masks g6ChildB's name in the prompt returned to officerA!
  const gradeChangeRes = await updateChildApplicationDetails({
    applicationId: g6ChildA.applicationId,
    gradeId: grade7.id,
    actor: officerA,
  });
  assert.ok(gradeChangeRes.waitlistPrompt);
  assert.equal(gradeChangeRes.waitlistPrompt?.masked, true);
  assert.equal(gradeChangeRes.waitlistPrompt?.childName, null);
  assert.equal(gradeChangeRes.waitlistPrompt?.familyId, null);

  const officerBTasks = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, g6ChildB.applicationId), eq(tasks.status, "open")));
  assert.ok(officerBTasks.some((t) => t.ownerId === officerB.id && t.title.includes("Place opened")));

  // Item 9: Now Grade 6 has 1 free place, AND g6ChildB is waitlisted at #1.
  // Issuing an offer to a third child g6ChildC ahead of the waitlist MUST warn & require a reason!
  const g6ChildC = await prepReady("+254791000303", "G6 Bypass Child", grade6.id, officerA);
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: g6ChildC.applicationId,
        toStage: "offer_issued",
        offerExpiresAt: futureDateIso(5),
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "WAITLIST_BYPASS_REASON_REQUIRED"
  );

  await moveApplicationStage({
    applicationId: g6ChildC.applicationId,
    toStage: "offer_issued",
    offerExpiresAt: futureDateIso(5),
    waitlistBypassReason: "Sibling priority approved by Head of Admissions",
    actor: officerA,
  });
  const bypassActs = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, g6ChildC.applicationId));
  assert.ok(
    bypassActs.some((a) => a.body?.includes("Sibling priority approved by Head of Admissions"))
  );

  // Item 6: Acceptance rejects future date (2030) and invalid method ("x")
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: g6ChildA.applicationId,
        toStage: "accepted",
        acceptedAt: "2030-01-01T10:00:00.000Z",
        acceptanceMethod: "Signed offer letter",
        actor: officerA,
      }),
    StageRuleError
  );
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: g6ChildA.applicationId,
        toStage: "accepted",
        acceptedAt: new Date().toISOString(),
        acceptanceMethod: "x",
        actor: officerA,
      }),
    StageRuleError
  );

  // Valid acceptance works
  await moveApplicationStage({
    applicationId: g6ChildA.applicationId,
    toStage: "accepted",
    acceptedAt: new Date().toISOString(),
    acceptanceMethod: "Signed offer letter",
    acceptanceFeePaid: true,
    actor: officerA,
  });

  // Item 5 + Item 7: Enrol g6ChildA with "MADEUP-001", verify open tasks closed, and reject "madeup-001" on another child
  const admTag = `MADEUP-${Math.floor(100 + Math.random() * 899)}`;
  await moveApplicationStage({
    applicationId: g6ChildA.applicationId,
    toStage: "enrolled",
    admissionNumber: `  ${admTag}  `,
    actor: officerA,
  });
  const openTasksAfterEnrol = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, g6ChildA.applicationId), eq(tasks.status, "open")));
  assert.equal(openTasksAfterEnrol.length, 0);

  await moveApplicationStage({
    applicationId: g6ChildC.applicationId,
    toStage: "accepted",
    acceptedAt: new Date().toISOString(),
    acceptanceMethod: "Email confirmation",
    actor: officerA,
  });
  await assert.rejects(
    () =>
      moveApplicationStage({
        applicationId: g6ChildC.applicationId,
        toStage: "enrolled",
        admissionNumber: admTag.toLowerCase(),
        actor: officerA,
      }),
    (err: unknown) => err instanceof StageRuleError && err.code === "DUPLICATE_ADMISSION_NUMBER"
  );

  // Item 7: Marking Lost closes open tasks; Reopening creates a new open next step
  await moveApplicationStage({
    applicationId: g6ChildC.applicationId,
    toStage: "lost",
    lostReasonId: feesReason.id,
    actor: officerA,
  });
  const openTasksAfterLost = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, g6ChildC.applicationId), eq(tasks.status, "open")));
  assert.equal(openTasksAfterLost.length, 0);

  await reopenApplication({
    applicationId: g6ChildC.applicationId,
    nextStepTitle: "Call parent about next intake",
    nextStepDueAt: futureDateIso(2),
    actor: officerA,
  });
  const openTasksAfterReopen = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, g6ChildC.applicationId), eq(tasks.status, "open")));
  assert.equal(openTasksAfterReopen.length, 1);
  assert.equal(openTasksAfterReopen[0].title, "Call parent about next intake");

  // Item 14: 2-working-day offer expiry reminder fires once and creates a deduplicated task
  const g7ReminderChild = await prepReady("+254791000304", "G7 Reminder Child", grade7.id, officerA);
  // First issue offer expiring in 10 days (outside 2-working-day window) -> should NOT remind yet
  await moveApplicationStage({
    applicationId: g7ReminderChild.applicationId,
    toStage: "offer_issued",
    offerExpiresAt: futureDateIso(10),
    actor: officerA,
  });
  const earlyTasks = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, g7ReminderChild.applicationId), eq(tasks.status, "open")));
  assert.equal(
    earlyTasks.some((t) => t.title.includes("2 working days")),
    false
  );

  // Move offer expiry inside the 2-working-day window -> sendOfferExpiryReminders creates reminder once
  await db
    .update(applications)
    .set({ offerExpiresAt: new Date(futureDateIso(1)) })
    .where(eq(applications.id, g7ReminderChild.applicationId));

  const firstRun = await sendOfferExpiryReminders();
  assert.ok(firstRun.remindedApplicationIds.includes(g7ReminderChild.applicationId));

  const remTasks1 = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, g7ReminderChild.applicationId), eq(tasks.status, "open")));
  const remActs1 = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, g7ReminderChild.applicationId));
  assert.ok(
    remTasks1.some((t) => t.taskKind === "offer_expiry_reminder" && t.title.includes("Offer expires"))
  );

  // Running reminder job again creates nothing new (no duplicate tasks or history entries)
  const secondRun = await sendOfferExpiryReminders();
  assert.equal(secondRun.remindedApplicationIds.includes(g7ReminderChild.applicationId), false);
  const remTasks2 = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, g7ReminderChild.applicationId), eq(tasks.status, "open")));
  const remActs2 = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, g7ReminderChild.applicationId));
  assert.equal(remTasks2.length, remTasks1.length);
  assert.equal(remActs2.length, remActs1.length);
});
