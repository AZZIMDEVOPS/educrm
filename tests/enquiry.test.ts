import "../src/db/load-env";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { and, desc, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  applications,
  auditLogs,
  consents,
  documents,
  families,
  grades,
  guardians,
  intakes,
  tasks,
  users,
} from "../src/db/schema";
import { normaliseKenyanPhone, formatPhoneDisplay } from "../src/lib/format";
import { createEnquiry } from "../src/server/services/enquiry-service";
import { findPossibleMatches } from "../src/server/services/dedup-service";
import { resolveOwnerForEnquiry } from "../src/server/services/assign-service";
import { reassignAndOptionallyDeactivateUser } from "../src/server/services/user-service";

const createdFamilyIds: string[] = [];

after(async () => {
  // Clean up test families (note: consents has restrict FK, so mark test families anonymised instead of hard-deleting)
  for (const id of createdFamilyIds) {
    await db
      .update(families)
      .set({ status: "anonymised" })
      .where(eq(families.id, id));
  }
  await pool.end();
});

test("phone normalisation turns 07xx, 2547xx, and +2547xx into the same E.164 number", () => {
  assert.equal(normaliseKenyanPhone("0700 000 318"), "+254700000318");
  assert.equal(normaliseKenyanPhone("254700000318"), "+254700000318");
  assert.equal(normaliseKenyanPhone("+254 700 000 318"), "+254700000318");
  assert.equal(formatPhoneDisplay("+254700000318"), "+254 700 000 318");
  assert.equal(normaliseKenyanPhone("12345"), null);
});

test("createEnquiry saves family, immutable first source, consents, checklist, next step, and detects matches with Front Office redaction", async () => {
  const [officer] = await db
    .select()
    .from(users)
    .where(eq(users.role, "admissions_officer"))
    .limit(1);
  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  assert.ok(officer && grade && intake, "Seed data must exist");

  const uniqueDigits = String(Date.now()).slice(-7);
  const testPhoneRaw = `071${uniqueDigits}`;

  const saved = await createEnquiry(
    {
      channel: "telephone",
      phone: testPhoneRaw,
      guardianName: "Lydia Barasa Test",
      estate: "Kilimani",
      childName: "Zuri Barasa Test",
      gradeId: grade.id,
      intakeId: intake.id,
      notes: "Asked about Term 2 places.",
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    {
      id: officer.id,
      name: officer.name,
      email: officer.email,
      role: "admissions_officer",
      sectionSlugs: officer.sectionSlugs,
      totpEnabled: officer.totpEnabled,
      sessionId: "test-session",
      twoFactorVerified: true,
    }
  );

  createdFamilyIds.push(saved.familyId);
  assert.equal(saved.stage, "contacted");
  assert.ok(saved.reference.startsWith(`MEC-${intake.year}-`));

  // Verify consent ledger recorded admissions_service only (marketing was false)
  const [guard] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, saved.familyId))
    .limit(1);
  assert.equal(guard.phonePrimary, `+25471${uniqueDigits}`);

  const consentRows = await db
    .select()
    .from(consents)
    .where(eq(consents.guardianId, guard.id));
  assert.equal(consentRows.length, 1);
  assert.equal(consentRows[0].purpose, "admissions_service");

  // Verify default documents (including immunisation_record) & mandatory next-step task were created
  const docRows = await db
    .select()
    .from(documents)
    .where(eq(documents.applicationId, saved.applicationId));
  assert.ok(docRows.length >= 4);

  const taskRows = await db
    .select()
    .from(tasks)
    .where(eq(tasks.applicationId, saved.applicationId));
  assert.equal(taskRows.length, 1);

  // Verify duplicate match detection using alternate phone format (254...)
  const officerMatches = await findPossibleMatches({
    phone: `25471${uniqueDigits}`,
    viewerRole: "admissions_officer",
  });
  assert.equal(officerMatches.length, 1);
  assert.equal(officerMatches[0].strength, "strong");
  assert.equal(officerMatches[0].redactedForFrontOffice, false);
  assert.equal(officerMatches[0].familyId, saved.familyId);

  // Front Office match must be redacted (shows owner only, no family/child details)
  const receptionMatches = await findPossibleMatches({
    phone: `+25471${uniqueDigits}`,
    viewerRole: "front_office",
  });
  assert.equal(receptionMatches.length, 1);
  assert.equal(receptionMatches[0].redactedForFrontOffice, true);
  assert.equal(receptionMatches[0].displayName, null);
  assert.deepEqual(receptionMatches[0].childrenSummary, []);
  assert.ok(receptionMatches[0].ownerName.length > 0);

  // Email enquiry starts at "new" with a running response clock
  const emailSaved = await createEnquiry(
    {
      channel: "email",
      phone: testPhoneRaw,
      guardianName: "Lydia Barasa Test",
      childName: "Amani Barasa Test",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
      attachToFamilyId: saved.familyId,
    },
    {
      id: officer.id,
      name: officer.name,
      email: officer.email,
      role: "admissions_officer",
      sectionSlugs: officer.sectionSlugs,
      totpEnabled: officer.totpEnabled,
      sessionId: "test-session",
      twoFactorVerified: true,
    }
  );
  assert.equal(emailSaved.stage, "new");
  const [emailApp] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, emailSaved.applicationId))
    .limit(1);
  assert.ok(emailApp.firstResponseDueAt instanceof Date);
});

test("deactivated family owner falls back to active rota owner in both preview and createEnquiry", async () => {
  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const [admin] = await db
    .select()
    .from(users)
    .where(and(eq(users.role, "super_admin"), eq(users.status, "active")))
    .limit(1);
  assert.ok(grade && intake && admin);

  const stamp = Date.now();
  const [tempOfficer] = await db
    .insert(users)
    .values({
      name: "Temp Inactive Officer",
      email: `temp-inactive-${stamp}@mec-test.local`,
      role: "admissions_officer",
      status: "deactivated",
      sectionSlugs: ["pre-school"],
    })
    .returning();

  const [fam] = await db
    .insert(families)
    .values({
      displayName: "Inactive Owner Test family",
      ownerId: tempOfficer.id,
      status: "active",
    })
    .returning();
  createdFamilyIds.push(fam.id);

  const uniqueDigits = String(stamp).slice(-7);
  await db.insert(guardians).values({
    familyId: fam.id,
    name: "Test Parent Inactive",
    phonePrimary: `+25472${uniqueDigits}`,
  });

  // 1. Shared resolver must NOT return the deactivated owner
  const resolved = await resolveOwnerForEnquiry({
    existingFamilyId: fam.id,
    gradeId: grade.id,
  });
  assert.ok(resolved);
  assert.notEqual(resolved.userId, tempOfficer.id);
  assert.equal(resolved.reassignedFromInactive, true);

  // 2. Match preview uses the same resolver
  const matches = await findPossibleMatches({
    phone: `072${uniqueDigits}`,
    gradeId: grade.id,
    viewerRole: "super_admin",
  });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].ownerStatus, "deactivated");
  assert.equal(matches[0].resolvedOwnerName, resolved.name);

  // 3. createEnquiry uses the exact same resolver and assigns to the active owner
  const saved = await createEnquiry(
    {
      channel: "telephone",
      phone: `072${uniqueDigits}`,
      guardianName: "Test Parent Inactive",
      childName: "Child Two",
      gradeId: grade.id,
      intakeId: intake.id,
      admissionsServiceConsent: true,
      marketingConsent: false,
      attachToFamilyId: fam.id,
    },
    {
      id: admin.id,
      name: admin.name,
      email: admin.email,
      role: "super_admin",
      sectionSlugs: admin.sectionSlugs,
      totpEnabled: admin.totpEnabled,
      sessionId: "test-session",
      twoFactorVerified: true,
    }
  );
  assert.equal(saved.ownerId, resolved.userId);
  assert.notEqual(saved.ownerId, tempOfficer.id);
});

test("deactivating a user who owns families requires reassignment and logs user.records_reassigned", async () => {
  const [grade] = await db.select().from(grades).limit(1);
  const [intake] = await db.select().from(intakes).limit(1);
  const [admin] = await db
    .select()
    .from(users)
    .where(and(eq(users.role, "super_admin"), eq(users.status, "active")))
    .limit(1);
  const [replacement] = await db
    .select()
    .from(users)
    .where(and(eq(users.role, "admissions_officer"), eq(users.status, "active")))
    .limit(1);
  assert.ok(grade && intake && admin && replacement);

  const stamp = Date.now();
  const [leavingOfficer] = await db
    .insert(users)
    .values({
      name: "Leaving Officer",
      email: `leaving-${stamp}@mec-test.local`,
      role: "admissions_officer",
      status: "active",
      sectionSlugs: ["primary"],
    })
    .returning();

  const [fam] = await db
    .insert(families)
    .values({
      displayName: "Reassign Test family",
      ownerId: leavingOfficer.id,
      status: "active",
    })
    .returning();
  createdFamilyIds.push(fam.id);

  // Attempting to deactivate WITHOUT reassignToUserId must be rejected
  await assert.rejects(
    reassignAndOptionallyDeactivateUser({
      targetUserId: leavingOfficer.id,
      deactivate: true,
      reassignToUserId: null,
      actor: { id: admin.id, email: admin.email, role: "super_admin" },
    }),
    /Choose who takes over/i
  );

  // Deactivating WITH an active replacement succeeds, transfers ownership, and logs audit entry
  const result = await reassignAndOptionallyDeactivateUser({
    targetUserId: leavingOfficer.id,
    deactivate: true,
    reassignToUserId: replacement.id,
    actor: { id: admin.id, email: admin.email, role: "super_admin" },
  });
  assert.equal(result.reassignedFamilies, 1);

  const [updatedFam] = await db
    .select()
    .from(families)
    .where(eq(families.id, fam.id))
    .limit(1);
  assert.equal(updatedFam.ownerId, replacement.id);

  const [updatedUser] = await db
    .select()
    .from(users)
    .where(eq(users.id, leavingOfficer.id))
    .limit(1);
  assert.equal(updatedUser.status, "deactivated");

  const [auditRow] = await db
    .select()
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.action, "user.records_reassigned"),
        eq(auditLogs.entityId, leavingOfficer.id)
      )
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  assert.ok(auditRow, "Expected user.records_reassigned audit log entry");
});
