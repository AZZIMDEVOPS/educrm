import "../src/db/load-env";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { and, desc, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  auditLogs,
  consents,
  families,
  grades,
  handoverNotes,
  intakes,
  users,
} from "../src/db/schema";
import { createEnquiry } from "../src/server/services/enquiry-service";
import {
  changeFamilyOwner,
  completeAndSetNextStep,
  ForbiddenError,
  getFamilyActivities,
  getFamilyRecord,
  listFamilies,
  logFamilyActivity,
  OWNER_ELIGIBLE_ROLES,
  recordStopAllRequest,
  upsertFamilyGuardian,
} from "../src/server/services/family-service";
import { findPossibleMatches } from "../src/server/services/dedup-service";
import type { SessionUser } from "../src/server/auth/session";

const createdFamilyIds: string[] = [];

after(async () => {
  for (const id of createdFamilyIds) {
    await db
      .update(families)
      .set({ status: "anonymised" })
      .where(eq(families.id, id));
  }
  await pool.end();
});

function toSessionUser(u: typeof users.$inferSelect): SessionUser {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role as SessionUser["role"],
    sectionSlugs: u.sectionSlugs ?? [],
    totpEnabled: u.totpEnabled,
    sessionId: "test-session",
    twoFactorVerified: true,
  };
}

test("family record enforces role scoping, Front Office redaction, unassigned officer view-only + stop-all, handover, duplicate flag, and audit logging", async () => {
  const allUsers = await db.select().from(users).where(eq(users.status, "active"));
  const admin = allUsers.find((u) => u.role === "super_admin");
  const hoa = allUsers.find((u) => u.role === "head_of_admissions");
  const officers = allUsers.filter((u) => u.role === "admissions_officer");
  const reception = allUsers.find((u) => u.role === "front_office");
  const marketing = allUsers.find((u) => u.role === "marketing");
  const leadership = allUsers.find((u) => u.role === "leadership");
  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);

  assert.ok(
    admin && hoa && officers.length >= 2 && reception && marketing && leadership && grade && intake,
    "Seed users, grades, and intakes must exist"
  );

  const stamp = String(Date.now()).slice(-7);
  const phone1 = `073${stamp}`;
  const phone2 = `074${stamp}`;

  // 1. Front Office creates family 1
  const createdByReception = await createEnquiry(
    {
      channel: "walk_in",
      phone: phone1,
      guardianName: "Grace Kamau",
      estate: "Kilimani",
      childName: "Neema Kamau",
      gradeId: grade.id,
      intakeId: intake.id,
      notes: "Walked in asking about Term 2.",
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    toSessionUser(reception)
  );
  createdFamilyIds.push(createdByReception.familyId);

  // Officer logs a later internal note on family 1 (as admin)
  await logFamilyActivity(
    {
      familyId: createdByReception.familyId,
      type: "note",
      summary: "Internal admissions follow-up note",
      body: "Should be hidden from Front Office.",
    },
    toSessionUser(admin)
  );

  // 2. Front Office views family 1 -> restricted view (no later notes, no documents, no consent)
  const foView = await getFamilyRecord(
    createdByReception.familyId,
    toSessionUser(reception)
  );
  assert.equal(foView.permissions.isFrontOfficeRestricted, true);
  assert.equal(foView.permissions.canEdit, false);
  assert.equal(foView.permissions.canRecordStop, false);
  assert.equal(foView.consent, null);
  assert.equal(foView.nextStep, null);
  assert.equal(foView.permissions.canUploadDocuments, true);
  assert.equal(foView.permissions.canViewDocuments, false);
  assert.equal(foView.permissions.canReviewDocuments, false);
  assert.ok(
    foView.children[0].documents.every(
      (d) =>
        d.originalFilename === null &&
        d.rejectionReason === null &&
        d.previousVersions.length === 0
    ),
    "Front Office sees upload-only checklist with zero file details or rejection notes"
  );
  assert.ok(
    foView.activities.items.every(
      (a) => a.summary !== "Internal admissions follow-up note"
    ),
    "Front Office must not see later internal notes"
  );

  // Verify family.read was logged in audit_logs
  const [readAudit] = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, "family.read"),
        eq(auditLogs.entityId, createdByReception.familyId),
        eq(auditLogs.userId, reception.id)
      )
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  assert.ok(readAudit, "Opening a family record must write family.read to audit_logs");

  // 3. Marketing & Leadership are blocked (403)
  await assert.rejects(
    getFamilyRecord(createdByReception.familyId, toSessionUser(marketing)),
    ForbiddenError
  );
  await assert.rejects(
    listFamilies({}, toSessionUser(leadership)),
    ForbiddenError
  );

  // 4. Create family 2 (as admin) so Front Office cannot view it
  const createdByAdmin = await createEnquiry(
    {
      channel: "telephone",
      phone: phone2,
      guardianName: "Samuel Njoroge",
      estate: "Karen",
      childName: "Tasha Njoroge",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: true,
    },
    toSessionUser(admin)
  );
  createdFamilyIds.push(createdByAdmin.familyId);

  await assert.rejects(
    getFamilyRecord(createdByAdmin.familyId, toSessionUser(reception)),
    ForbiddenError
  );

  // 5. Make family 2 unassigned -> Officer gets view-only EXCEPT canRecordStop = true
  await db
    .update(families)
    .set({ ownerId: null })
    .where(eq(families.id, createdByAdmin.familyId));
  await db
    .update(families)
    .set({ updatedAt: new Date() })
    .where(eq(families.id, createdByAdmin.familyId));
  // Also clear application ownerId so officer is not application owner
  const { applications: appsTable } = await import("../src/db/schema");
  await db
    .update(appsTable)
    .set({ ownerId: null })
    .where(eq(appsTable.familyId, createdByAdmin.familyId));

  const officerUnassignedView = await getFamilyRecord(
    createdByAdmin.familyId,
    toSessionUser(officers[0])
  );
  assert.equal(officerUnassignedView.permissions.isUnassignedViewOnly, true);
  assert.equal(officerUnassignedView.permissions.canEdit, false);
  assert.equal(officerUnassignedView.permissions.canLogActivity, false);
  assert.equal(officerUnassignedView.permissions.canManageTasks, false);
  assert.equal(officerUnassignedView.permissions.canRecordStop, true);

  await assert.rejects(
    logFamilyActivity(
      { familyId: createdByAdmin.familyId, type: "note", summary: "Should fail" },
      toSessionUser(officers[0])
    ),
    ForbiddenError
  );

  // Officer CAN still record stop-all on an unassigned family
  const guard2 = officerUnassignedView.guardians[0];
  await recordStopAllRequest(
    { familyId: createdByAdmin.familyId, guardianId: guard2.id, note: "Parent asked to stop" },
    toSessionUser(officers[0])
  );
  const withdrawnRows = await db
    .select()
    .from(consents)
    .where(and(eq(consents.guardianId, guard2.id), eq(consents.action, "withdrawn")));
  assert.ok(withdrawnRows.length >= 2, "Stop-all must append withdrawn consent rows");

  // 6. Change owner requires handover note, active user, AND eligible role (rejects deactivated, Leadership, Marketing, Front Office)
  const [deactivatedUser] = await db
    .insert(users)
    .values({
      name: "Deactivated Target",
      email: `deact-${stamp}@mec-test.local`,
      role: "admissions_officer",
      status: "deactivated",
    })
    .returning();

  for (const ineligible of [deactivatedUser, leadership, marketing, reception]) {
    await assert.rejects(
      changeFamilyOwner(
        {
          familyId: createdByAdmin.familyId,
          newOwnerId: ineligible.id,
          handoverNote: "Handing over",
        },
        toSessionUser(hoa)
      ),
      /active Admissions Officer, Head of Admissions, or Super Admin/i
    );
  }

  // activeOwners list in getFamilyRecord must contain ONLY eligible roles
  const hoaViewBefore = await getFamilyRecord(
    createdByAdmin.familyId,
    toSessionUser(hoa)
  );
  assert.ok(
    hoaViewBefore.activeOwners.every((o) =>
      (OWNER_ELIGIBLE_ROLES as readonly string[]).includes(o.role)
    ),
    "activeOwners dropdown must exclude Leadership, Marketing, and Front Office"
  );

  await changeFamilyOwner(
    {
      familyId: createdByAdmin.familyId,
      newOwnerId: officers[0].id,
      handoverNote: "Family visited on Saturday, prefers afternoon calls.",
    },
    toSessionUser(hoa)
  );

  const [hoRow] = await db
    .select()
    .from(handoverNotes)
    .where(eq(handoverNotes.familyId, createdByAdmin.familyId))
    .limit(1);
  assert.ok(hoRow, "Handover note must be saved");

  // Changes filter must include the owner change naming old owner, new owner, and handover note
  const changesAfterOwner = await getFamilyActivities({
    familyId: createdByAdmin.familyId,
    actor: toSessionUser(hoa),
    filter: "changes",
  });
  const ownerChangeItem = changesAfterOwner.items.find((a) =>
    a.summary.includes(`Owner changed from Unassigned to ${officers[0].name}`)
  );
  assert.ok(ownerChangeItem, "Owner change must appear under Changes filter");
  assert.ok(
    ownerChangeItem.body?.includes("Family visited on Saturday, prefers afternoon calls."),
    "Owner change under Changes filter must include the handover note"
  );

  // Another officer (officers[1]) must now be blocked (403)
  await assert.rejects(
    getFamilyRecord(createdByAdmin.familyId, toSessionUser(officers[1])),
    ForbiddenError
  );

  // 7. Complete and set next step rejects past dates and empty titles
  const assignedView = await getFamilyRecord(
    createdByAdmin.familyId,
    toSessionUser(officers[0])
  );
  await assert.rejects(
    completeAndSetNextStep(
      {
        familyId: createdByAdmin.familyId,
        completeTaskId: assignedView.nextStep?.id ?? null,
        nextTitle: "Past date test",
        nextType: "call",
        nextDueAt: new Date("2020-01-01T10:00:00Z"),
      },
      toSessionUser(officers[0])
    ),
    /must be in the future/i
  );

  await assert.rejects(
    completeAndSetNextStep(
      {
        familyId: createdByAdmin.familyId,
        completeTaskId: assignedView.nextStep?.id ?? null,
        nextTitle: "   ",
        nextType: "call",
        nextDueAt: new Date(Date.now() + 86400_000),
      },
      toSessionUser(officers[0])
    ),
    /Enter the next step/i
  );

  await completeAndSetNextStep(
    {
      familyId: createdByAdmin.familyId,
      completeTaskId: assignedView.nextStep?.id ?? null,
      outcome: "Spoke to Samuel",
      nextTitle: "Send fee structure",
      nextType: "email",
      nextDueAt: new Date(Date.now() + 86400_000),
    },
    toSessionUser(officers[0])
  );

  // 8. Adding & editing a guardian flags duplicate without merging, saves language/channel, and logs Changes entries
  const upsertRes = await upsertFamilyGuardian(
    {
      familyId: createdByAdmin.familyId,
      name: "Second Guardian",
      relationship: "Mother",
      phonePrimary: phone1,
      preferredChannel: "email",
      preferredLanguage: "sw",
    },
    toSessionUser(officers[0])
  );
  assert.equal(upsertRes.possibleMatches.length, 1);
  assert.equal(upsertRes.possibleMatches[0].familyId, createdByReception.familyId);
  assert.equal(upsertRes.guardian.preferredLanguage, "sw");
  assert.equal(upsertRes.guardian.preferredChannel, "email");

  await upsertFamilyGuardian(
    {
      familyId: createdByAdmin.familyId,
      guardianId: upsertRes.guardian.id,
      name: "Second Guardian Updated",
      relationship: "Mother",
      phonePrimary: phone1,
      preferredChannel: "telephone",
      preferredLanguage: "en",
    },
    toSessionUser(officers[0])
  );

  const changesAfterGuardian = await getFamilyActivities({
    familyId: createdByAdmin.familyId,
    actor: toSessionUser(officers[0]),
    filter: "changes",
  });
  assert.ok(
    changesAfterGuardian.items.some((a) =>
      a.summary.startsWith("Guardian added: Second Guardian")
    ),
    "Guardian added must appear under Changes filter"
  );
  assert.ok(
    changesAfterGuardian.items.some((a) =>
      a.summary.startsWith("Guardian edited: Second Guardian Updated")
    ),
    "Guardian edited must appear under Changes filter"
  );

  // 9. Marketing gets masked match results (same as Front Office), while familyId still allows "Same family"
  const mktMatches = await findPossibleMatches({
    phone: phone1,
    viewerRole: "marketing",
  });
  assert.equal(mktMatches.length, 2);
  for (const m of mktMatches) {
    assert.equal(m.redactedForFrontOffice, true);
    assert.equal(m.displayName, null);
    assert.equal(m.guardianSummary, null);
    assert.deepEqual(m.childrenSummary, []);
    assert.ok(m.ownerName.length > 0);
  }
  assert.ok(mktMatches.some((m) => m.familyId === createdByReception.familyId));
});
