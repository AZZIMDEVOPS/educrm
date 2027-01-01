import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { and, desc, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  activities,
  applications,
  assessmentResults,
  auditLogs,
  children,
  consents,
  documents,
  documentTypes,
  families,
  grades,
  guardians,
  intakes,
  tasks,
  users,
  visits,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";
import {
  ForbiddenError,
  recordStopAllRequest,
} from "../src/server/services/family-service";
import {
  detectRealMimeType,
  getUploadsDir,
  MAX_DOCUMENT_BYTES,
  readDocumentFile,
  reviewDocument,
  setCurrentDocument,
  uploadApplicationDocument,
} from "../src/server/services/document-service";
import {
  declineMergeRequest,
  dismissDuplicateFlag,
  executeFamilyMerge,
  getMergePreview,
  requestFamilyMerge,
  undoFamilyMerge,
} from "../src/server/services/merge-service";
import { getFamilyRecord } from "../src/server/services/family-service";
import {
  bookVisit,
  recordAssessmentResult,
  updateVisitStatus,
} from "../src/server/services/visit-service";

function randKePhone() {
  return `07${crypto.randomInt(10000000, 99999999)}`;
}

async function getUserByRole(role: SessionUser["role"]): Promise<SessionUser> {
  const [u] = await db
    .select()
    .from(users)
    .where(and(eq(users.role, role), eq(users.status, "active")))
    .limit(1);
  assert.ok(u, `Expected active seeded user with role ${role}`);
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

async function getTwoOfficers(): Promise<[SessionUser, SessionUser]> {
  const rows = await db
    .select()
    .from(users)
    .where(and(eq(users.role, "admissions_officer"), eq(users.status, "active")));
  assert.ok(rows.length >= 2, "Expected at least 2 active admissions officers");
  return [
    {
      id: rows[0].id,
      name: rows[0].name,
      email: rows[0].email,
      role: rows[0].role,
      sectionSlugs: rows[0].sectionSlugs ?? [],
      totpEnabled: rows[0].totpEnabled,
      sessionId: "test-session-1",
      twoFactorVerified: true,
    },
    {
      id: rows[1].id,
      name: rows[1].name,
      email: rows[1].email,
      role: rows[1].role,
      sectionSlugs: rows[1].sectionSlugs ?? [],
      totpEnabled: rows[1].totpEnabled,
      sessionId: "test-session-2",
      twoFactorVerified: true,
    },
  ];
}

test("Documents: magic-byte validation, AES-256-GCM encryption, version retention, backup-restore proof, and role enforcement", async () => {
  const admin = await getUserByRole("super_admin");
  const frontOffice = await getUserByRole("front_office");
  const marketing = await getUserByRole("marketing");
  const leadership = await getUserByRole("leadership");
  const [officerA, officerB] = await getTwoOfficers();

  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const [docType] = await db.select().from(documentTypes).limit(1);

  // Create a family via Front Office (so Front Office created it) and assign to officerA
  const created = await createEnquiry(
    {
      channel: "walk_in",
      phone: randKePhone(),
      guardianName: "Doc Test Parent",
      childName: "Doc Test Child",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    frontOffice
  );
  await db
    .update(families)
    .set({ ownerId: officerA.id })
    .where(eq(families.id, created.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerA.id })
    .where(eq(applications.id, created.applicationId));

  // Create a second family NOT created by Front Office and unassigned
  const unassignedFam = await createEnquiry(
    {
      channel: "telephone",
      phone: randKePhone(),
      guardianName: "Unassigned Doc Parent",
      childName: "Unassigned Doc Child",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db
    .update(families)
    .set({ ownerId: null })
    .where(eq(families.id, unassignedFam.familyId));
  await db
    .update(applications)
    .set({ ownerId: null })
    .where(eq(applications.id, unassignedFam.applicationId));

  // 1. Magic-byte spoofing & >10MB rejection
  const fakePdf = Buffer.from("<html><body>not a pdf</body></html>", "utf8");
  assert.equal(detectRealMimeType(fakePdf), null);
  await assert.rejects(
    () =>
      uploadApplicationDocument({
        familyId: created.familyId,
        applicationId: created.applicationId,
        documentTypeId: docType.id,
        originalFilename: "spoof.pdf",
        buffer: fakePdf,
        actor: admin,
      }),
    /PDF, JPG, and PNG/i
  );

  const oversized = Buffer.concat([
    Buffer.from("%PDF-1.4\n"),
    Buffer.alloc(MAX_DOCUMENT_BYTES + 10),
  ]);
  await assert.rejects(
    () =>
      uploadApplicationDocument({
        familyId: created.familyId,
        applicationId: created.applicationId,
        documentTypeId: docType.id,
        originalFilename: "huge.pdf",
        buffer: oversized,
        actor: admin,
      }),
    /10 MB/i
  );

  // 2. Front Office uploads v1 on family they created (ALLOWED), blocked on unassigned family they didn't create
  const pdfV1 = Buffer.from("%PDF-1.4\n%MEC-TEST-MADE-UP-BIRTH-CERT-V1\n%%EOF\n", "utf8");
  const up1 = await uploadApplicationDocument({
    familyId: created.familyId,
    applicationId: created.applicationId,
    documentTypeId: docType.id,
    originalFilename: "birth-cert-v1.pdf",
    buffer: pdfV1,
    actor: frontOffice,
  });
  assert.equal(up1.version, 1);
  assert.equal(up1.status, "pending");

  // Front Office CANNOT upload to a family they did not create
  await assert.rejects(
    () =>
      uploadApplicationDocument({
        familyId: unassignedFam.familyId,
        applicationId: unassignedFam.applicationId,
        documentTypeId: docType.id,
        originalFilename: "other.pdf",
        buffer: pdfV1,
        actor: frontOffice,
      }),
    ForbiddenError
  );

  // Front Office CANNOT view/download or review the document they uploaded!
  await assert.rejects(
    () => readDocumentFile({ documentId: up1.id, mode: "view", actor: frontOffice }),
    ForbiddenError
  );
  await assert.rejects(
    () => reviewDocument({ documentId: up1.id, decision: "verified", actor: frontOffice }),
    ForbiddenError
  );

  // Marketing, Leadership, other Officer (officerB), and unassigned Officer are all blocked
  for (const denied of [marketing, leadership, officerB]) {
    await assert.rejects(
      () => readDocumentFile({ documentId: up1.id, mode: "view", actor: denied }),
      ForbiddenError
    );
    await assert.rejects(
      () => reviewDocument({ documentId: up1.id, decision: "verified", actor: denied }),
      ForbiddenError
    );
  }
  await assert.rejects(
    () =>
      uploadApplicationDocument({
        familyId: unassignedFam.familyId,
        applicationId: unassignedFam.applicationId,
        documentTypeId: docType.id,
        originalFilename: "unassigned.pdf",
        buffer: pdfV1,
        actor: officerA,
      }),
    ForbiddenError
  );

  // 3. Ciphertext on disk is encrypted (does NOT contain plaintext) and view/download logs audit
  const [docRow1] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, up1.id))
    .limit(1);
  const rawDiskBytes = await fs.readFile(path.join(getUploadsDir(), docRow1.storagePath!));
  assert.equal(rawDiskBytes.includes(Buffer.from("MEC-TEST-MADE-UP-BIRTH-CERT-V1")), false);

  const viewed = await readDocumentFile({ documentId: up1.id, mode: "view", actor: officerA });
  assert.deepEqual(viewed.buffer, pdfV1);

  const [auditView] = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.entityId, up1.id), eq(auditLogs.action, "document.view")))
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  assert.ok(auditView, "Viewing a document must write document.view to audit_logs");

  // 4. Reject requires a reason; replacing keeps old encrypted file & history
  await assert.rejects(
    () => reviewDocument({ documentId: up1.id, decision: "rejected", actor: officerA }),
    /reason/i
  );
  await reviewDocument({
    documentId: up1.id,
    decision: "rejected",
    rejectionReason: "Blurry scan",
    actor: officerA,
  });

  const pdfV2 = Buffer.from("%PDF-1.4\n%MEC-TEST-MADE-UP-BIRTH-CERT-V2-CLEAR\n%%EOF\n", "utf8");
  const up2 = await uploadApplicationDocument({
    familyId: created.familyId,
    applicationId: created.applicationId,
    documentTypeId: docType.id,
    originalFilename: "birth-cert-v2.pdf",
    buffer: pdfV2,
    actor: officerA,
  });
  assert.equal(up2.version, 2);
  assert.notEqual(up2.id, up1.id);

  // Verify old v1 row is still preserved (isCurrent=false) and still decrypts cleanly!
  const [oldRow] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, up1.id))
    .limit(1);
  assert.equal(oldRow.isCurrent, false);
  assert.equal(oldRow.replacedByDocumentId, up2.id);
  const readOld = await readDocumentFile({ documentId: up1.id, mode: "download", actor: admin });
  assert.deepEqual(readOld.buffer, pdfV1);

  // 5. Backup & restore proof for uploaded encrypted document (user requirement #7)
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "mec-one-doc-backup-"));
  const archivePath = path.join(tmpRoot, "uploads-backup.tar.gz");
  const restoreDir = path.join(tmpRoot, "restored-uploads");
  await fs.mkdir(restoreDir, { recursive: true });
  try {
    execFileSync("tar", ["-czf", archivePath, "-C", getUploadsDir(), "."]);
    execFileSync("tar", ["-xzf", archivePath, "-C", restoreDir]);
    const restoredRead = await readDocumentFile({
      documentId: up2.id,
      mode: "download",
      actor: admin,
      uploadsDirOverride: restoreDir,
    });
    assert.deepEqual(
      restoredRead.buffer,
      pdfV2,
      "Restored encrypted document from backup archive must decrypt byte-for-byte identically"
    );
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test("Merging: officer can only request, HoA/Admin can merge with guardian/child combining & same-intake choice, stop-all preserved, and 30-day undo reverses all", async () => {
  const admin = await getUserByRole("super_admin");
  const hoa = await getUserByRole("head_of_admissions");
  const frontOffice = await getUserByRole("front_office");
  const marketing = await getUserByRole("marketing");
  const leadership = await getUserByRole("leadership");
  const [officerA] = await getTwoOfficers();

  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const sharedPhone = randKePhone();

  // Create two separate families with the same parent phone and same child name & intake
  const famTarget = await createEnquiry(
    {
      channel: "telephone",
      phone: sharedPhone,
      guardianName: "Lydia MergeTest",
      guardianEmail: "lydia.merge@example.com",
      childName: "Zuri MergeTest",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: true,
    },
    admin
  );
  const famSource = await createEnquiry(
    {
      channel: "walk_in",
      phone: sharedPhone,
      guardianName: "Lydia MergeTest",
      childName: "Zuri MergeTest",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db
    .update(families)
    .set({ ownerId: officerA.id })
    .where(eq(families.id, famSource.familyId));

  // Record stop-all on source family's guardian (must remain enforced after merge AND after undo!)
  const [srcGuard] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, famSource.familyId))
    .limit(1);
  await recordStopAllRequest(
    { familyId: famSource.familyId, guardianId: srcGuard.id, note: "Parent requested stop" },
    admin
  );

  // Officer can request merge, but CANNOT execute or undo
  const mergeReq = await requestFamilyMerge({
    sourceFamilyId: famSource.familyId,
    targetFamilyId: famTarget.familyId,
    reason: "Same parent and child",
    actor: officerA,
  });
  assert.equal(mergeReq.status, "pending");

  await assert.rejects(
    () =>
      executeFamilyMerge({
        sourceFamilyId: famSource.familyId,
        targetFamilyId: famTarget.familyId,
        actor: officerA,
      }),
    ForbiddenError
  );

  // Front Office, Marketing, Leadership are blocked
  for (const denied of [frontOffice, marketing, leadership]) {
    await assert.rejects(
      () =>
        getMergePreview({
          sourceFamilyId: famSource.familyId,
          targetFamilyId: famTarget.familyId,
          actor: denied,
        }),
      ForbiddenError
    );
  }

  // Preview detects likely guardian match, likely child match, and same-intake conflict
  const preview = await getMergePreview({
    sourceFamilyId: famSource.familyId,
    targetFamilyId: famTarget.familyId,
    actor: hoa,
  });
  assert.equal(preview.likelyGuardianMatches.length, 1);
  assert.equal(preview.likelyChildMatches.length, 1);
  assert.equal(preview.likelyChildMatches[0].sameIntakeConflicts.length, 1);

  const gMatch = preview.likelyGuardianMatches[0];
  const cMatch = preview.likelyChildMatches[0];

  // Combining child with same-intake conflict WITHOUT choosing active app is rejected
  await assert.rejects(
    () =>
      executeFamilyMerge({
        sourceFamilyId: famSource.familyId,
        targetFamilyId: famTarget.familyId,
        combineChildren: [
          { sourceChildId: cMatch.sourceChildId, targetChildId: cMatch.targetChildId },
        ],
        actor: hoa,
      }),
    /stays active/i
  );

  // Execute confirmed merge (keep target's application active; source's becomes lost in history)
  const mergeRow = await executeFamilyMerge({
    sourceFamilyId: famSource.familyId,
    targetFamilyId: famTarget.familyId,
    mergeRequestId: mergeReq.id,
    combineGuardians: [
      { sourceGuardianId: gMatch.sourceGuardianId, targetGuardianId: gMatch.targetGuardianId },
    ],
    combineChildren: [
      {
        sourceChildId: cMatch.sourceChildId,
        targetChildId: cMatch.targetChildId,
        keepApplicationByIntake: { [intake.id]: famTarget.applicationId },
      },
    ],
    actor: hoa,
  });

  // Verify surviving family has stop-all propagated, all consents intact, and superseded app kept in history
  const tgtGuardsAfter = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, famTarget.familyId));
  assert.ok(tgtGuardsAfter.every((g) => g.optedOutAll), "Stop-all must apply after merge");

  const [supApp] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, famSource.applicationId))
    .limit(1);
  assert.equal(supApp.stage, "closed_duplicate", "Superseded duplicate must use closed_duplicate, not lost");
  assert.equal(supApp.firstChannel, "walk_in", "First source must never be overwritten");

  const allConsentsAfter = await db
    .select()
    .from(consents)
    .innerJoin(guardians, eq(guardians.id, consents.guardianId))
    .where(eq(guardians.familyId, famTarget.familyId));
  assert.ok(allConsentsAfter.length >= 3, "All immutable consent entries must be preserved");

  // Add post-merge notes: one family-level (stays on target), one app-linked (moves back with source app)
  const [postFamNote] = await db
    .insert(activities)
    .values({
      familyId: famTarget.familyId,
      applicationId: null,
      type: "note",
      direction: "internal",
      summary: "Post-merge family note",
      createdBy: hoa.id,
    })
    .returning();
  const [postAppNote] = await db
    .insert(activities)
    .values({
      familyId: famTarget.familyId,
      applicationId: famSource.applicationId,
      type: "note",
      direction: "internal",
      summary: "Post-merge note on source application",
      createdBy: hoa.id,
    })
    .returning();

  // Undo after 30 days is blocked
  await assert.rejects(
    () =>
      undoFamilyMerge({
        mergeId: mergeRow.id,
        actor: hoa,
        now: new Date(Date.now() + 31 * 24 * 60 * 60 * 1000),
      }),
    /30-day undo window/i
  );

  // Officer cannot undo
  await assert.rejects(
    () => undoFamilyMerge({ mergeId: mergeRow.id, actor: officerA }),
    ForbiddenError
  );

  // Undo within 30 days restores source family, child/guardian separation, and superseded app stage
  await undoFamilyMerge({ mergeId: mergeRow.id, actor: hoa });

  const [restoredFam] = await db
    .select()
    .from(families)
    .where(eq(families.id, famSource.familyId))
    .limit(1);
  assert.equal(restoredFam.status, "active");

  const [restoredApp] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, famSource.applicationId))
    .limit(1);
  assert.equal(restoredApp.familyId, famSource.familyId);
  assert.equal(restoredApp.childId, cMatch.sourceChildId);
  assert.equal(restoredApp.stage, "contacted", "Superseded application stage must be restored");

  const [restoredGuard] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.id, srcGuard.id))
    .limit(1);
  assert.equal(restoredGuard.familyId, famSource.familyId);
  assert.equal(restoredGuard.mergedIntoGuardianId, null);
  assert.equal(restoredGuard.optedOutAll, true, "Stop-all must never be cleared on undo");

  const [famNoteAfter] = await db
    .select()
    .from(activities)
    .where(eq(activities.id, postFamNote.id))
    .limit(1);
  const [appNoteAfter] = await db
    .select()
    .from(activities)
    .where(eq(activities.id, postAppNote.id))
    .limit(1);
  assert.equal(famNoteAfter.familyId, famTarget.familyId, "Family-level post-merge note stays on surviving family");
  assert.equal(appNoteAfter.familyId, famSource.familyId, "App-linked post-merge note moves back with its application");
});

test("Visits & Assessments: cannot mark attended/no-show before start time, editable areas, and role scoping", async () => {
  const admin = await getUserByRole("super_admin");
  const frontOffice = await getUserByRole("front_office");
  const marketing = await getUserByRole("marketing");
  const leadership = await getUserByRole("leadership");
  const [officerA, officerB] = await getTwoOfficers();

  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);

  const fam = await createEnquiry(
    {
      channel: "telephone",
      phone: randKePhone(),
      guardianName: "Visit Test Parent",
      childName: "Visit Test Child",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: officerA.id }).where(eq(families.id, fam.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerA.id })
    .where(eq(applications.id, fam.applicationId));

  const startsAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const endsAt = new Date(startsAt.getTime() + 60 * 60 * 1000);

  // Blocked roles cannot book visits
  for (const denied of [frontOffice, marketing, leadership, officerB]) {
    await assert.rejects(
      () =>
        bookVisit({
          familyId: fam.familyId,
          applicationId: fam.applicationId,
          type: "tour",
          startsAt,
          endsAt,
          actor: denied,
        }),
      ForbiddenError
    );
  }

  // Assigned officer books a visit
  const visit = await bookVisit({
    familyId: fam.familyId,
    applicationId: fam.applicationId,
    type: "assessment",
    startsAt,
    endsAt,
    hostId: officerA.id,
    notes: "Bring previous report forms",
    actor: officerA,
  });
  assert.equal(visit.status, "booked");

  // Cannot mark attended more than 30 min before start, or no-show before start time!
  await assert.rejects(
    () =>
      updateVisitStatus({
        visitId: visit.id,
        status: "attended",
        actor: officerA,
        now: new Date(startsAt.getTime() - 45 * 60_000),
      }),
    /within 30 minutes of its start time|before its start time/i
  );
  await assert.rejects(
    () =>
      updateVisitStatus({
        visitId: visit.id,
        status: "no_show",
        actor: officerA,
        now: new Date(startsAt.getTime() - 60_000),
      }),
    /before its start time/i
  );

  // Once start time is reached, marking attended succeeds
  const attended = await updateVisitStatus({
    visitId: visit.id,
    status: "attended",
    actor: officerA,
    now: new Date(startsAt.getTime() + 10_000),
  });
  assert.equal(attended.status, "attended");

  // Record assessment result with editable areas
  const assessment = await recordAssessmentResult({
    familyId: fam.familyId,
    applicationId: fam.applicationId,
    visitId: visit.id,
    areas: { Literacy: "Strong", Numeracy: "Good", Readiness: "Ready", Kiswahili: "Good" },
    scoreSummary: "82%",
    assessorId: officerA.id,
    comments: "Confident in reading and counting",
    recommendation: "admit",
    actor: officerA,
  });
  assert.equal(assessment.recommendation, "admit");

  const [savedAssessment] = await db
    .select()
    .from(assessmentResults)
    .where(eq(assessmentResults.id, assessment.id))
    .limit(1);
  assert.equal(savedAssessment.areas.Kiswahili, "Good");

  // Blocked roles cannot record assessments
  await assert.rejects(
    () =>
      recordAssessmentResult({
        familyId: fam.familyId,
        applicationId: fam.applicationId,
        areas: { Literacy: "OK" },
        recommendation: "admit",
        actor: frontOffice,
      }),
    ForbiddenError
  );

  // Blank assessment (empty scores + no summary) must be rejected on server (item #2)
  await assert.rejects(
    () =>
      recordAssessmentResult({
        familyId: fam.familyId,
        applicationId: fam.applicationId,
        areas: { Literacy: "", Numeracy: "   " },
        scoreSummary: "",
        recommendation: "admit",
        actor: officerA,
      }),
    /at least one area score/i
  );

  // Cancel visit requires a reason (item #10)
  const visit2 = await bookVisit({
    familyId: fam.familyId,
    applicationId: fam.applicationId,
    type: "tour",
    startsAt: new Date(Date.now() + 4 * 60 * 60 * 1000),
    endsAt: new Date(Date.now() + 5 * 60 * 60 * 1000),
    actor: officerA,
  });
  await assert.rejects(
    () => updateVisitStatus({ visitId: visit2.id, status: "cancelled", actor: officerA }),
    /reason/i
  );
  const cancelled = await updateVisitStatus({
    visitId: visit2.id,
    status: "cancelled",
    notes: "Parent rescheduled trip",
    actor: officerA,
  });
  assert.equal(cancelled.status, "cancelled");
});

test("Review items 1, 3, 4, 5, 8: merge privacy masking, duplicate request block, full doc/visit/assessment/task carry-over & undo, persistent match flags", async () => {
  const admin = await getUserByRole("super_admin");
  const hoa = await getUserByRole("head_of_admissions");
  const [officerA, officerB] = await getTwoOfficers();

  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const [docType] = await db.select().from(documentTypes).limit(1);

  const sharedPhone = randKePhone();
  const unrelatedPhone = randKePhone();

  // Family 1 owned by officerB
  const famB = await createEnquiry(
    {
      channel: "telephone",
      phone: sharedPhone,
      guardianName: "Private OfficerB Parent",
      childName: "Child CarryOver",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: officerB.id }).where(eq(families.id, famB.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerB.id })
    .where(eq(applications.id, famB.applicationId));

  // Unrelated family owned by officerB (NOT a possible match)
  const famUnrelatedB = await createEnquiry(
    {
      channel: "telephone",
      phone: unrelatedPhone,
      guardianName: "Unrelated OfficerB Parent",
      childName: "Unrelated Child",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db
    .update(families)
    .set({ ownerId: officerB.id })
    .where(eq(families.id, famUnrelatedB.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerB.id })
    .where(eq(applications.id, famUnrelatedB.applicationId));

  // Family 2 ("Different family" with same phone) owned by officerA -> MUST persist possibleDuplicateFamilyId (item #5)
  const famA = await createEnquiry(
    {
      channel: "walk_in",
      phone: sharedPhone,
      guardianName: "Private OfficerB Parent",
      childName: "Child CarryOver",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
      attachToFamilyId: null,
    },
    admin
  );
  await db.update(families).set({ ownerId: officerA.id }).where(eq(families.id, famA.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerA.id })
    .where(eq(applications.id, famA.applicationId));

  const [appABefore] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, famA.applicationId))
    .limit(1);
  assert.equal(
    appABefore.possibleDuplicateFamilyId,
    famB.familyId,
    "Choosing 'Different family' on matching phone must keep a persistent match flag"
  );

  // Item #1 Privacy: officerA CANNOT preview or request merge with unrelated famUnrelatedB (403)
  await assert.rejects(
    () =>
      getMergePreview({
        sourceFamilyId: famA.familyId,
        targetFamilyId: famUnrelatedB.familyId,
        actor: officerA,
      }),
    ForbiddenError
  );
  await assert.rejects(
    () =>
      requestFamilyMerge({
        sourceFamilyId: famA.familyId,
        targetFamilyId: famUnrelatedB.familyId,
        reason: "Trying to probe",
        actor: officerA,
      }),
    ForbiddenError
  );

  // Item #1 Privacy: for recorded possible match (famB owned by officerB), preview returns famB MASKED
  const maskedPreview = await getMergePreview({
    sourceFamilyId: famA.familyId,
    targetFamilyId: famB.familyId,
    actor: officerA,
  });
  assert.equal(maskedPreview.target.masked, true);
  assert.equal(maskedPreview.target.displayName, "Existing family on file");
  assert.equal(maskedPreview.target.guardians.length, 0);
  assert.equal(maskedPreview.target.children.length, 0);

  // Item #8: First pending merge request succeeds; second for the same pair is rejected
  await requestFamilyMerge({
    sourceFamilyId: famA.familyId,
    targetFamilyId: famB.familyId,
    reason: "Recorded duplicate match",
    actor: officerA,
  });
  await assert.rejects(
    () =>
      requestFamilyMerge({
        sourceFamilyId: famA.familyId,
        targetFamilyId: famB.familyId,
        reason: "Duplicate second request",
        actor: officerA,
      }),
    /already pending/i
  );

  // Item #4: Put a document, visit, and assessment on famA (which will become closed_duplicate),
  // AND also upload the same document type on famB (active) to verify BOTH files are kept!
  const pdfA = Buffer.from("%PDF-1.4\n%DOC-FROM-CLOSED-DUPLICATE\n%%EOF\n", "utf8");
  const pdfB = Buffer.from("%PDF-1.4\n%DOC-FROM-ACTIVE-APP\n%%EOF\n", "utf8");
  const docA = await uploadApplicationDocument({
    familyId: famA.familyId,
    applicationId: famA.applicationId,
    documentTypeId: docType.id,
    originalFilename: "from-dup.pdf",
    buffer: pdfA,
    actor: admin,
  });
  const docB = await uploadApplicationDocument({
    familyId: famB.familyId,
    applicationId: famB.applicationId,
    documentTypeId: docType.id,
    originalFilename: "from-active.pdf",
    buffer: pdfB,
    actor: admin,
  });
  const visitA = await bookVisit({
    familyId: famA.familyId,
    applicationId: famA.applicationId,
    type: "tour",
    startsAt: new Date(Date.now() + 3 * 60 * 60 * 1000),
    endsAt: new Date(Date.now() + 4 * 60 * 60 * 1000),
    actor: admin,
  });
  const assessA = await recordAssessmentResult({
    familyId: famA.familyId,
    applicationId: famA.applicationId,
    areas: { Literacy: "Good" },
    recommendation: "admit",
    actor: admin,
  });

  // Check tasks on famA BEFORE merge
  const tasksABefore = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, famA.applicationId), eq(tasks.status, "open")));
  assert.ok(tasksABefore.length >= 1, "famA must have an open next step before merge");

  // Execute merge as Head of Admissions combining child (keep famB active, close famA as closed_duplicate)
  const fullPreview = await getMergePreview({
    sourceFamilyId: famA.familyId,
    targetFamilyId: famB.familyId,
    actor: hoa,
  });
  const cMatch = fullPreview.likelyChildMatches[0];
  assert.ok(cMatch);

  const mergeRow = await executeFamilyMerge({
    sourceFamilyId: famA.familyId,
    targetFamilyId: famB.familyId,
    combineChildren: [
      {
        sourceChildId: cMatch.sourceChildId,
        targetChildId: cMatch.targetChildId,
        keepApplicationByIntake: { [intake.id]: famB.applicationId },
      },
    ],
    actor: hoa,
  });

  // AFTER MERGE assertions:
  const [appAAfter] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, famA.applicationId))
    .limit(1);
  assert.equal(appAAfter.stage, "closed_duplicate");

  const openTasksAAfter = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, famA.applicationId), eq(tasks.status, "open")));
  assert.equal(openTasksAAfter.length, 0, "Open tasks on closed_duplicate must be cancelled");

  const [visitAfter] = await db.select().from(visits).where(eq(visits.id, visitA.id)).limit(1);
  assert.equal(visitAfter.applicationId, famB.applicationId, "Visit must move to active application");

  const [assessAfter] = await db
    .select()
    .from(assessmentResults)
    .where(eq(assessmentResults.id, assessA.id))
    .limit(1);
  assert.equal(assessAfter.applicationId, famB.applicationId, "Assessment must move to active application");

  const [docAAfter] = await db.select().from(documents).where(eq(documents.id, docA.id)).limit(1);
  const [docBAfter] = await db.select().from(documents).where(eq(documents.id, docB.id)).limit(1);
  assert.equal(docAAfter.applicationId, famB.applicationId, "Document from closed app must move to active app");
  assert.equal(docAAfter.isCurrent, false, "When both apps have same doc type, active app's file stays current");
  assert.equal(docBAfter.isCurrent, true);

  // Staff can switch which copy is current
  await setCurrentDocument({ documentId: docA.id, actor: hoa });
  const [docASwitched] = await db.select().from(documents).where(eq(documents.id, docA.id)).limit(1);
  assert.equal(docASwitched.isCurrent, true);

  // AFTER UNDO assertions: everything restored cleanly (docs, visits, assessments, tasks, stage, match flag)
  await undoFamilyMerge({ mergeId: mergeRow.id, actor: hoa });

  const [appAUndo] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, famA.applicationId))
    .limit(1);
  assert.equal(appAUndo.stage, "contacted");
  assert.equal(appAUndo.duplicateDismissedAt, null, "Possible match flag must be restored on undo");

  const openTasksAUndo = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, famA.applicationId), eq(tasks.status, "open")));
  assert.ok(openTasksAUndo.length >= 1, "Cancelled next step must be restored on undo");

  const [visitUndo] = await db.select().from(visits).where(eq(visits.id, visitA.id)).limit(1);
  assert.equal(visitUndo.applicationId, famA.applicationId);

  const [assessUndo] = await db
    .select()
    .from(assessmentResults)
    .where(eq(assessmentResults.id, assessA.id))
    .limit(1);
  assert.equal(assessUndo.applicationId, famA.applicationId);

  const [docAUndo] = await db.select().from(documents).where(eq(documents.id, docA.id)).limit(1);
  assert.equal(docAUndo.applicationId, famA.applicationId);
  assert.equal(docAUndo.isCurrent, true);
});

test("Document merge/undo invariants: same doc type without Set-as-current, with Set-as-current, with post-merge upload; plus Decline & Not-a-match", async () => {
  const admin = await getUserByRole("super_admin");
  const hoa = await getUserByRole("head_of_admissions");
  const [officerA] = await getTwoOfficers();
  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const [docType] = await db.select().from(documentTypes).limit(1);

  async function makePairWithBirthCerts(tag: string) {
    const phone = randKePhone();
    const f1 = await createEnquiry(
      {
        channel: "telephone",
        phone,
        guardianName: `DocUndo ${tag}`,
        childName: `Kid ${tag}`,
        gradeId: grade.id,
        intakeId: intake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    const f2 = await createEnquiry(
      {
        channel: "walk_in",
        phone,
        guardianName: `DocUndo ${tag}`,
        childName: `Kid ${tag}`,
        gradeId: grade.id,
        intakeId: intake.id,
        admissionsServiceConsent: true,
        marketingConsent: false,
      },
      admin
    );
    const d1 = await uploadApplicationDocument({
      familyId: f1.familyId,
      applicationId: f1.applicationId,
      documentTypeId: docType.id,
      originalFilename: `${tag}-f1.pdf`,
      buffer: Buffer.from(`%PDF-1.4\n%${tag}-F1\n%%EOF\n`, "utf8"),
      actor: admin,
    });
    const d2 = await uploadApplicationDocument({
      familyId: f2.familyId,
      applicationId: f2.applicationId,
      documentTypeId: docType.id,
      originalFilename: `${tag}-f2.pdf`,
      buffer: Buffer.from(`%PDF-1.4\n%${tag}-F2\n%%EOF\n`, "utf8"),
      actor: admin,
    });
    const preview = await getMergePreview({
      sourceFamilyId: f2.familyId,
      targetFamilyId: f1.familyId,
      actor: hoa,
    });
    const cMatch = preview.likelyChildMatches[0];
    const mergeRow = await executeFamilyMerge({
      sourceFamilyId: f2.familyId,
      targetFamilyId: f1.familyId,
      combineChildren: [
        {
          sourceChildId: cMatch.sourceChildId,
          targetChildId: cMatch.targetChildId,
          keepApplicationByIntake: { [intake.id]: f1.applicationId },
        },
      ],
      actor: hoa,
    });
    // Opening the family record while merged must NEVER create a spurious Missing row on the closed_duplicate app
    await getFamilyRecord(f1.familyId, hoa, { skipAudit: true });
    return { f1, f2, d1, d2, mergeRow };
  }

  // Case A: Same doc type on both sides, NO "Set as current", then undo
  {
    const { f1, f2, d1, d2, mergeRow } = await makePairWithBirthCerts("CaseA");
    await undoFamilyMerge({ mergeId: mergeRow.id, actor: hoa });

    const cur1 = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, f1.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      );
    const cur2 = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, f2.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      );
    assert.equal(cur1.length, 1, "Case A: active app must have exactly 1 current row");
    assert.equal(cur1[0].id, d1.id);
    assert.equal(cur2.length, 1, "Case A: restored app must have exactly 1 current row (no extra Missing)");
    assert.equal(cur2[0].id, d2.id);
  }

  // Case B: Same doc type on both sides, WITH "Set as current" on d2 before undo
  {
    const { f1, f2, d1, d2, mergeRow } = await makePairWithBirthCerts("CaseB");
    await setCurrentDocument({ documentId: d2.id, actor: hoa });
    await undoFamilyMerge({ mergeId: mergeRow.id, actor: hoa });

    const cur1 = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, f1.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      );
    const cur2 = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, f2.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      );
    assert.equal(cur1.length, 1, "Case B: surviving app must restore its own current file");
    assert.equal(cur1[0].id, d1.id);
    assert.equal(cur2.length, 1, "Case B: restored app must have its own file as current (not Missing)");
    assert.equal(cur2[0].id, d2.id);
  }

  // Case C: Same doc type on both sides, WITH a new version uploaded AFTER the merge on active app
  {
    const { f1, f2, d2, mergeRow } = await makePairWithBirthCerts("CaseC");
    const dPost = await uploadApplicationDocument({
      familyId: f1.familyId,
      applicationId: f1.applicationId,
      documentTypeId: docType.id,
      originalFilename: "CaseC-post-merge.pdf",
      buffer: Buffer.from("%PDF-1.4\n%CaseC-POST\n%%EOF\n", "utf8"),
      actor: hoa,
    });
    await undoFamilyMerge({ mergeId: mergeRow.id, actor: hoa });

    const cur1 = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, f1.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      );
    const cur2 = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, f2.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      );
    assert.equal(cur1.length, 1, "Case C: post-merge upload stays current on active app without second row");
    assert.equal(cur1[0].id, dPost.id);
    assert.equal(cur2.length, 1, "Case C: restored app gets its own file back cleanly");
    assert.equal(cur2[0].id, d2.id);
  }

  // Smaller #2 & #3: Decline merge request with reason + "Not a match" closes pending request & logs history
  const p = randKePhone();
  const fa = await createEnquiry(
    {
      channel: "telephone",
      phone: p,
      guardianName: "Decline Test A",
      childName: "Child A",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  const fb = await createEnquiry(
    {
      channel: "walk_in",
      phone: p,
      guardianName: "Decline Test B",
      childName: "Child B",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await db.update(families).set({ ownerId: officerA.id }).where(eq(families.id, fb.familyId));
  await db
    .update(applications)
    .set({ ownerId: officerA.id })
    .where(eq(applications.id, fb.applicationId));

  const req1 = await requestFamilyMerge({
    sourceFamilyId: fb.familyId,
    targetFamilyId: fa.familyId,
    reason: "Checking phone match",
    actor: officerA,
  });
  await assert.rejects(
    () => declineMergeRequest({ requestId: req1.id, reason: "Different", actor: officerA }),
    ForbiddenError
  );
  const declined = await declineMergeRequest({
    requestId: req1.id,
    reason: "Different households sharing a family phone",
    actor: hoa,
  });
  assert.equal(declined.status, "rejected");

  // Re-request, then press "Not a match" -> closes pending request AND adds history entry
  await requestFamilyMerge({
    sourceFamilyId: fb.familyId,
    targetFamilyId: fa.familyId,
    reason: "Second check",
    actor: officerA,
  });
  await dismissDuplicateFlag({
    familyId: fb.familyId,
    applicationId: fb.applicationId,
    actor: hoa,
  });
  const recAfterDismiss = await getFamilyRecord(fb.familyId, hoa, { skipAudit: true });
  assert.equal(recAfterDismiss.pendingMergeTargetIds.length, 0, "Not-a-match must close pending merge request");
  assert.ok(
    recAfterDismiss.activities.items.some((a) =>
      a.summary.includes("Marked possible duplicate as not a match")
    ),
    "Not-a-match must record who pressed it in family history"
  );
});

test.after(async () => {
  await pool.end();
});
