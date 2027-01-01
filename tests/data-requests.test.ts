import "../src/db/load-env";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import JSZip from "jszip";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  applicationForms,
  applications,
  auditLogs,
  dataRequests,
  documents,
  documentTypes,
  guardians,
  inboundEmails,
  outboundMessages,
  sequenceEnrolments,
  sequences,
  users,
  visitSlots,
} from "../src/db/schema";
import { DATA_REQUEST_TYPES, dataRequestPill } from "../src/lib/data-requests";
import {
  createDataRequest,
  DataRequestError,
  dataRequestDates,
  getDataRequest,
  listDataRequests,
  listFamilyDataRequests,
  searchRequestFamilies,
  updateDataRequest,
} from "../src/server/services/data-request-service";
import {
  getUploadsDir,
  resolveSafeUploadPath,
  uploadApplicationDocument,
} from "../src/server/services/document-service";
import {
  collectFamilyData,
  exportFamilyData,
  renderFamilyPdf,
} from "../src/server/services/family-export-service";
import { getFormForStaff, saveFormAsStaff } from "../src/server/services/application-form-service";
import { ForbiddenError, logFamilyActivity } from "../src/server/services/family-service";
import { saveInboundAttachmentsForEmail } from "../src/server/services/inbound-attachment-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import { ensureReferralCode } from "../src/server/services/referral-service";
import { bookVisit } from "../src/server/services/visit-service";
import { getNairobiParts } from "../src/server/services/working-time";
import type { SessionUser } from "../src/server/auth/session";
import { actorFor, makeFamily } from "./helpers";

process.env.FILE_ENCRYPTION_KEY ??= crypto.randomBytes(32).toString("hex");
after(() => pool.end());

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const today = () => getNairobiParts(new Date()).ymd;

const record = (actor: SessionUser, extra: object = {}) =>
  createDataRequest(
    {
      type: "access",
      requesterName: "Test Parent Kamau",
      requesterContact: "0700 000 318",
      receivedVia: "email",
      receivedOn: today(),
      ...extra,
    },
    actor
  );

async function readyToExport(actor: SessionUser, familyId: string) {
  const { id } = await record(actor, { familyId });
  await updateDataRequest(id, { action: "confirm_identity", note: "Called back" }, actor);
  return id;
}

test("A request is due at the end of the seventh day in Nairobi, whatever the hour", () => {
  const now = new Date("2027-01-10T21:30:00Z"); // 11 January, 12:30 AM in Nairobi
  const { receivedAt, dueAt } = dataRequestDates("2027-01-11", now);
  assert.equal(receivedAt, now);
  assert.equal(dueAt.toISOString(), "2027-01-18T20:59:59.000Z");
  assert.equal(
    dataRequestDates("2027-01-04", now).receivedAt.toISOString(),
    "2027-01-03T21:00:00.000Z"
  );
  for (const bad of ["2027-01-12", "2025-01-01", "2027-02-30", "", "yesterday"]) {
    assert.throws(() => dataRequestDates(bad, now), DataRequestError, bad);
  }
});

test("The deadline is described in words", () => {
  const label = (daysLeft: number) => dataRequestPill({ status: "open", daysLeft }).label;
  assert.deepEqual([7, 1, 0, -1, -3].map(label), [
    "7 days left",
    "1 day left",
    "Due today",
    "1 day overdue",
    "3 days overdue",
  ]);
  assert.equal(dataRequestPill({ status: "completed", daysLeft: -3 }).label, "Completed");
});

test("Super Admin handles requests, Head of Admissions reads them, and nobody else sees them", async () => {
  const admin = await actorFor("super_admin");
  const head = await actorFor("head_of_admissions");
  const { familyId } = await makeFamily(admin);
  const id = await readyToExport(admin, familyId);

  const seen = await getDataRequest(id, head);
  assert.equal(seen.canManage, false);
  assert.ok((await listDataRequests("open", head)).rows.some((r) => r.id === id));
  assert.equal((await listFamilyDataRequests(familyId, head))?.canRecord, false);

  await assert.rejects(record(head), ForbiddenError);
  await assert.rejects(updateDataRequest(id, { action: "reopen" }, head), ForbiddenError);
  await assert.rejects(exportFamilyData(id, "json", head), ForbiddenError);
  await assert.rejects(searchRequestFamilies("Kamau", head), ForbiddenError);

  for (const role of ["admissions_officer", "front_office", "marketing", "leadership"] as const) {
    const actor = await actorFor(role);
    await assert.rejects(listDataRequests("open", actor), ForbiddenError, role);
    await assert.rejects(getDataRequest(id, actor), ForbiddenError, role);
    await assert.rejects(exportFamilyData(id, "zip", actor), ForbiddenError, role);
    assert.equal(await listFamilyDataRequests(familyId, actor), null, role);
  }
});

test("Nothing can be downloaded or completed before the identity check, and history is kept", async () => {
  const admin = await actorFor("super_admin");
  const { familyId } = await makeFamily(admin);
  const other = await makeFamily(admin);
  const { id } = await record(admin);
  const done = { action: "close", status: "completed", outcome: "Handed over in person" } as const;

  await assert.rejects(exportFamilyData(id, "json", admin), /checked who is asking/);
  await assert.rejects(updateDataRequest(id, done, admin), /checked who is asking/);
  await updateDataRequest(id, { action: "confirm_identity", note: "Saw them at the office" }, admin);
  await assert.rejects(exportFamilyData(id, "json", admin), /Choose the family/);

  // Choosing or changing the family starts the identity check again
  await updateDataRequest(id, { action: "link_family", familyId }, admin);
  await assert.rejects(exportFamilyData(id, "json", admin), /checked who is asking/);
  await assert.rejects(
    updateDataRequest(
      id,
      { action: "link_family", familyId, guardianId: crypto.randomUUID() },
      admin
    ),
    /not on the chosen family/
  );
  await updateDataRequest(id, { action: "link_family", familyId: other.familyId }, admin);
  await updateDataRequest(id, { action: "confirm_identity", note: "Called back" }, admin);
  await exportFamilyData(id, "json", admin);
  await updateDataRequest(id, done, admin);

  await assert.rejects(exportFamilyData(id, "json", admin), /closed/);
  await assert.rejects(updateDataRequest(id, done, admin), /closed/);
  await updateDataRequest(id, { action: "reopen" }, admin);

  const seen = await getDataRequest(id, admin);
  assert.equal(seen.status, "in_progress");
  assert.deepEqual(
    seen.history.map((h) => h.label),
    [
      "Request recorded",
      "Identity checked",
      "Family chosen",
      "Family chosen",
      "Identity checked",
      "Family data downloaded",
      "Request closed",
      "Request reopened",
    ]
  );
});

test("Only access and portability requests include a copy, and objections need no identity check", async () => {
  const admin = await actorFor("super_admin");
  const { familyId } = await makeFamily(admin);
  for (const { key, includesExport } of DATA_REQUEST_TYPES) {
    const { id } = await record(admin, { type: key, familyId });
    await updateDataRequest(id, { action: "confirm_identity", note: "Called back" }, admin);
    const attempt = exportFamilyData(id, "json", admin);
    if (includesExport) await attempt;
    else await assert.rejects(attempt, /does not include a copy/, key);
  }
  const { id } = await record(admin, { type: "objection", familyId });
  await updateDataRequest(id, { action: "close", status: "completed", outcome: "Stopped" }, admin);
  const [row] = await db.select().from(dataRequests).where(eq(dataRequests.id, id));
  assert.equal(row.status, "completed");
});

test("The ZIP holds the family's data, documents and attachments, and nothing about others", async () => {
  const admin = await actorFor("super_admin");
  const secret = crypto.randomBytes(4).toString("hex");
  const email = `parent.${secret}@example.com`;
  const fam = await makeFamily(admin, {
    guardianName: `Lydia ${secret}`,
    guardianEmail: email,
    childName: "Amani Barasa",
    notes: "Prefers mornings",
  });
  const referrer = await makeFamily(admin, { guardianName: `Hidden Referrer${secret}` });
  const [refGuardian] = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, referrer.familyId));
  await ensureReferralCode({ familyId: referrer.familyId, guardianId: refGuardian.id }, admin);
  await db
    .update(applications)
    .set({ referredByGuardianId: refGuardian.id })
    .where(eq(applications.id, fam.applicationId));
  await logFamilyActivity(
    { familyId: fam.familyId, type: "note", summary: "Asked about 🚌 and Ĩ letters" },
    admin
  );

  const [docType] = await db
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.slug, "birth_certificate"));
  assert.ok(docType);
  const upload = () =>
    uploadApplicationDocument({
      familyId: fam.familyId,
      applicationId: fam.applicationId,
      documentTypeId: docType.id,
      originalFilename: "birth.pdf",
      buffer: PDF,
      actor: admin,
    });
  await upload();
  await upload();

  const received = (values: object) =>
    db
      .insert(inboundEmails)
      .values({
        providerMessageId: crypto.randomUUID(),
        fromEmail: email.toUpperCase(),
        subject: "Papers",
        bodyText: "See attached",
        receivedAt: new Date(),
        status: "threaded",
        ...values,
      })
      .returning();
  const [mail] = await received({ familyId: fam.familyId });
  await received({ subject: "Waiting to be sorted", status: "needs_matching" });
  await received({ subject: "Someone else", fromEmail: "other@example.com", status: "needs_matching" });
  await saveInboundAttachmentsForEmail({
    inboundEmailId: mail.id,
    familyId: fam.familyId,
    attachments: [
      {
        filename: "../../report.pdf",
        mimeType: "application/pdf",
        contentBase64: PDF.toString("base64"),
      },
    ],
  });

  const id = await readyToExport(admin, fam.familyId);
  const file = await exportFamilyData(id, "zip", admin);
  assert.match(file.filename, /^mec-one-family-data-\d{4}-\d{2}-\d{2}\.zip$/);
  const zip = await JSZip.loadAsync(file.buffer);
  const names = Object.values(zip.files)
    .filter((f) => !f.dir)
    .map((f) => f.name)
    .sort();
  assert.deepEqual(names, [
    "documents/Amani-Barasa-Birth-certificate-version-1.pdf",
    "documents/Amani-Barasa-Birth-certificate-version-2.pdf",
    "email-attachments/report.pdf",
    "family-data.json",
    "family-data.pdf",
  ]);
  for (const name of names.slice(0, 3)) {
    assert.deepEqual(await zip.file(name)!.async("nodebuffer"), PDF, name);
  }

  const text = await zip.file("family-data.json")!.async("string");
  const data = JSON.parse(text);
  assert.equal(data.guardians[0].email, email);
  assert.equal(data.children[0].name, "Amani Barasa");
  assert.equal(data.applications[0].reference, fam.reference);
  assert.equal(data.applications[0].referredByAnotherParent, true);
  assert.ok(data.history.some((h: { details: string }) => h.details === "Prefers mornings"));
  assert.equal(data.consents.length, 1);
  assert.deepEqual(
    data.emailsFromFamily.map((e: { subject: string }) => e.subject),
    ["Papers", "Waiting to be sorted"]
  );
  assert.deepEqual(data.filesMissing, []);
  assert.ok(!text.includes("Hidden Referrer"), "the referring parent is another family");
  assert.ok(!text.includes(admin.name), "staff names are left out");
  assert.ok(!text.includes(fam.familyId), "internal ids are left out");

  const [entry] = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.action, "family.data_export"), eq(auditLogs.entityId, fam.familyId)));
  assert.deepEqual(entry.afterJson, { requestId: id, format: "zip", files: 3, filesMissing: 0 });

  // A stored file that has gone missing is reported, and the rest still arrives
  const [doc] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.applicationId, fam.applicationId),
        eq(documents.originalFilename, "birth.pdf"),
        eq(documents.version, 1)
      )
    );
  await fs.rm(resolveSafeUploadPath(getUploadsDir(), doc.storagePath!));
  const second = await JSZip.loadAsync((await exportFamilyData(id, "zip", admin)).buffer);
  const partial = JSON.parse(await second.file("family-data.json")!.async("string"));
  assert.deepEqual(partial.filesMissing, ["documents/Amani-Barasa-Birth-certificate-version-1.pdf"]);
  assert.ok(second.file("documents/Amani-Barasa-Birth-certificate-version-2.pdf"));

  const { data: raw } = await collectFamilyData(fam.familyId);
  assert.equal((await renderFamilyPdf(raw)).subarray(0, 5).toString(), "%PDF-");
});

test("The copy includes the application form, with religion and health, and logs that they were read", async () => {
  const admin = await actorFor("super_admin");
  const fam = await makeFamily(admin, { childName: "Amani Barasa" });
  await getFormForStaff(fam.applicationId, admin);
  await saveFormAsStaff(
    fam.applicationId,
    { placeOfBirth: "Kisumu", sensitiveConsent: "yes", religion: "Quaker" },
    admin
  );

  const id = await readyToExport(admin, fam.familyId);
  const file = await exportFamilyData(id, "json", admin);
  const [form] = JSON.parse(file.buffer.toString("utf8")).applicationForms;
  assert.equal(form.application, fam.reference);
  assert.equal(form.child, "Amani Barasa");
  assert.equal(form.status, "in_progress");
  assert.ok(form.answers.some((a: { answer: string }) => a.answer === "Kisumu"));
  assert.ok(!JSON.stringify(form.answers).includes("Quaker"), "kept in their own part");
  assert.deepEqual(form.religionAndHealth, [{ question: "Religion or denomination", answer: "Quaker" }]);

  const readings = () =>
    db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "application_form.religion_health_read"),
          eq(auditLogs.entityId, fam.applicationId)
        )
      );
  const [reading, ...more] = await readings();
  assert.equal(more.length, 0);
  assert.equal(reading.userId, admin.id);
  assert.deepEqual(reading.afterJson, { requestId: id });
  assert.ok(!JSON.stringify(reading).includes("Quaker"), "the log never holds the answers");
  assert.equal(
    (await exportFamilyData(id, "pdf", admin)).buffer.subarray(0, 5).toString(),
    "%PDF-"
  );

  // Answers that can no longer be read are reported, and the rest still arrives
  await db
    .update(applicationForms)
    .set({ sensitiveEncrypted: "damaged" })
    .where(eq(applicationForms.applicationId, fam.applicationId));
  const partial = JSON.parse((await exportFamilyData(id, "json", admin)).buffer.toString("utf8"));
  assert.deepEqual(partial.applicationForms[0].religionAndHealth, []);
  assert.deepEqual(partial.filesMissing, [
    "Religion and health answers on the application form for Amani Barasa",
  ]);
  assert.equal((await readings()).length, 2, "nothing was read the last time");
});

test("A visit in a shared visiting time shows this family only, without the host or the staff note", async () => {
  const admin = await actorFor("super_admin");
  const secret = crypto.randomBytes(4).toString("hex");
  const fam = await makeFamily(admin, { childName: "Zuri Barasa" });
  const other = await makeFamily(admin, {
    guardianName: `Other Parent ${secret}`,
    childName: `Other Child ${secret}`,
  });
  const [host] = await db
    .insert(users)
    .values({
      name: `Host ${secret}`,
      email: `host.${secret}@example.test`,
      passwordHash: "not-a-real-hash",
      role: "front_office",
      status: "active",
    })
    .returning();
  const startsAt = new Date(Date.now() + 90 * 864e5);
  const [slot] = await db
    .insert(visitSlots)
    .values({
      type: "tour",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 36e5),
      capacity: 5,
      hostId: host.id,
      note: `Staff note ${secret}`,
    })
    .returning();
  for (const f of [other, fam]) {
    await bookVisit({
      familyId: f.familyId,
      applicationId: f.applicationId,
      type: "tour",
      slotId: slot.id,
      actor: admin,
    });
  }

  const { data } = await collectFamilyData(fam.familyId);
  assert.deepEqual(
    data.applications[0].visits.map((v) => [v.type, v.startsAt, v.endsAt, v.status]),
    [["tour", startsAt.toISOString(), slot.endsAt.toISOString(), "booked"]]
  );
  assert.ok(data.history.some((h) => h.summary.includes("booked for Zuri Barasa")));
  assert.ok(!JSON.stringify(data).includes(secret), "no other family, host or staff note");
});

test("After a merge the request follows the family, and mail sent under the old record is included", async () => {
  const admin = await actorFor("super_admin");
  const old = await makeFamily(admin);
  const kept = await makeFamily(admin);
  const [guardian] = await db.select().from(guardians).where(eq(guardians.familyId, old.familyId));
  await db.insert(outboundMessages).values({
    familyId: old.familyId,
    guardianId: guardian.id,
    subject: "Sent before the merge",
    body: "Hello",
    status: "sent",
    sentAt: new Date(),
  });
  const [app] = await db.select().from(applications).where(eq(applications.familyId, old.familyId));
  const [sequence] = await db.select().from(sequences).limit(1);
  await db.insert(sequenceEnrolments).values({
    sequenceId: sequence.id,
    familyId: old.familyId,
    applicationId: app.id,
    guardianId: guardian.id,
    sequenceName: "New enquiry follow-up",
    status: "stopped",
    stoppedAt: new Date(),
    stopReason: `Stopped by ${admin.name}`,
  });
  const id = await readyToExport(admin, old.familyId);
  const merge = await executeFamilyMerge({
    sourceFamilyId: old.familyId,
    targetFamilyId: kept.familyId,
    actor: admin,
  });

  assert.equal((await getDataRequest(id, admin)).family?.familyId, kept.familyId);
  assert.ok((await listFamilyDataRequests(kept.familyId, admin))?.rows.some((r) => r.id === id));
  const { data: merged } = await collectFamilyData(kept.familyId);
  assert.deepEqual(
    merged.followUpSequences.map((s) => [s.name, s.guardian, s.status, s.stopReason]),
    [["New enquiry follow-up", guardian.name, "stopped", "Stopped by staff"]]
  );
  const data = JSON.parse((await exportFamilyData(id, "json", admin)).buffer.toString());
  assert.equal(data.guardians.length, 2);
  assert.equal(data.applications.length, 2);
  assert.ok(
    data.emailsToFamily.some((m: { subject: string }) => m.subject === "Sent before the merge")
  );

  await undoFamilyMerge({ mergeId: merge.id, actor: admin });
  assert.equal((await getDataRequest(id, admin)).family?.familyId, old.familyId);
  const apart = JSON.parse((await exportFamilyData(id, "json", admin)).buffer.toString());
  assert.equal(apart.applications.length, 1);
});

test("Family search finds parents, children and references, and treats % as a plain letter", async () => {
  const admin = await actorFor("super_admin");
  const unique = crypto.randomBytes(4).toString("hex");
  const fam = await makeFamily(admin, { guardianName: `Parent ${unique}`, childName: `Child ${unique}` });
  for (const q of [`parent ${unique}`, `CHILD ${unique}`, fam.reference]) {
    const found = await searchRequestFamilies(q, admin);
    assert.ok(found.some((f) => f.familyId === fam.familyId), q);
  }
  assert.deepEqual(await searchRequestFamilies("%%", admin), []);
});
