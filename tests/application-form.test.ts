import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  activities,
  applicationForms,
  applications,
  auditLogs,
  children,
  consents,
  documents,
  documentTypes,
  emailOutbox,
  families,
  grades,
  guardians,
  inAppAlerts,
  intakes,
  outboundMessages,
  sections,
  sequenceEnrolments,
  sequences,
  stageChanges,
  systemSettings,
  tasks,
  users,
} from "../src/db/schema";
import {
  APPLICATION_FIELDS,
  APPLICATION_LINK_MARKER,
  cleanAnswers,
  cleanRuleOverrides,
  findAnswerProblems,
  isFieldRequired,
  visibleFields,
} from "../src/lib/application-form";
import type { UserRole } from "../src/server/auth/rbac";
import type { SessionUser } from "../src/server/auth/session";
import {
  ApplicationFormError,
  copyLinkAsStaff,
  emailLinkAsStaff,
  getAnswersForStaff,
  getFormForFamily,
  getFormForStaff,
  getReligionHealthForStaff,
  getSiblingToken,
  reopenFormAsStaff,
  saveFieldRules,
  saveFormAsFamily,
  saveFormAsStaff,
  startApplicationFromEnquiry,
  startApplicationOnWebsite,
  submitFormAsFamily,
  submitFormAsStaff,
  turnOffLinkAsStaff,
  uploadDocumentAsFamily,
} from "../src/server/services/application-form-service";
import { uploadApplicationDocument } from "../src/server/services/document-service";
import { ForbiddenError, getFamilyRecord } from "../src/server/services/family-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";
import {
  editOutboundMessage,
  releaseOutboundMessage,
} from "../src/server/services/message-service";
import { hashDraftToken, submitPublicEnquiry } from "../src/server/services/public-enquire-service";
import { startSequenceForApplication, updateSequence } from "../src/server/services/sequence-service";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF");

const randToken = () => crypto.randomBytes(24).toString("hex");
const randPhone = () => `07${crypto.randomInt(10000000, 99999999)}`;
const randEmail = () => `parent.${crypto.randomBytes(5).toString("hex")}@example.com`;
const tokenOf = (path: string) => path.split("/").pop()!;

async function staff(role: UserRole, index = 0): Promise<SessionUser> {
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
  assert.ok(rows[index], `no active ${role}`);
  return rows[index] as SessionUser;
}

async function pickPlace(sectionSlug = "primary") {
  const [grade] = await db
    .select({ id: grades.id })
    .from(grades)
    .innerJoin(sections, eq(sections.id, grades.sectionId))
    .where(and(eq(sections.slug, sectionSlug), eq(grades.isActive, true)))
    .orderBy(asc(grades.sortOrder))
    .limit(1);
  const [intake] = await db.select().from(intakes).where(eq(intakes.isActive, true)).limit(1);
  return { gradeId: grade.id, intakeId: intake.id };
}

async function start(
  extra: { email?: string; section?: string; sameFamilyToken?: string; phone?: string } = {}
) {
  const draftToken = randToken();
  const phone = extra.phone ?? randPhone();
  const started = await startApplicationOnWebsite({
    draftToken,
    admissionsConsent: true,
    name: "Grace Wanjiru",
    phone,
    email: extra.email,
    childName: "Brian Kamau",
    sameFamilyToken: extra.sameFamilyToken,
    ...(await pickPlace(extra.section)),
  });
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(draftToken)));
  return { ...started, token: tokenOf(started.path), app, phone, draftToken };
}

const GOOD_ANSWERS = {
  childName: "Brian Kamau Wanjiru",
  dateOfBirth: "2019-04-12",
  placeOfBirth: "Nairobi",
  gender: "Boy",
  curriculum: "cbc",
  currentSchool: "Sunrise Academy",
  currentGrade: "PP2",
  hearAboutMec: "Website",
  emergencyName: "Aunt Rose",
  emergencyRelationship: "Aunt",
  emergencyPhone: "0722 000 111",
  g1Relationship: "Mother",
  g1Occupation: "Accountant",
  g1Nationality: "Kenyan",
  g1Town: "Nairobi",
  g1Estate: "Langata",
};
const AGREED = { answers: {}, declarationName: "Grace Wanjiru", agreed: true };

async function stageOf(applicationId: string) {
  const [row] = await db
    .select({ stage: applications.stage })
    .from(applications)
    .where(eq(applications.id, applicationId));
  return row.stage;
}

async function docTypeId(slug: string) {
  const [row] = await db.select().from(documentTypes).where(eq(documentTypes.slug, slug));
  return row.id;
}

/** Slugs of the documents the form asks a primary applicant for before the interview. */
async function neededNow(token: string) {
  return (await getFormForFamily(token)).documents.filter((d) => d.need === "now");
}

const upload = (token: string, documentTypeId: string) =>
  uploadDocumentAsFamily(token, { documentTypeId, originalFilename: "birth.pdf", buffer: PDF });

test.after(() => pool.end());

const failsWith = (status: number) => (err: unknown) =>
  err instanceof ApplicationFormError && err.status === status;

test("religion and health questions are all marked sensitive, and nothing asks about discipline", () => {
  const about = (f: (typeof APPLICATION_FIELDS)[number]) => `${f.key} ${f.label} ${f.hint ?? ""}`;
  for (const f of APPLICATION_FIELDS) {
    if (/health|medical|medicine|allerg|disab|illness|religio|denominat/i.test(about(f))) {
      assert.equal(f.sensitive, true, f.key);
    }
    assert.doesNotMatch(about(f), /disciplin|suspend|expel/i);
  }
});

test("question rules: section defaults, school's changes, groups and unknown fields", () => {
  const keys = (section: "pre-school" | "senior") =>
    visibleFields(section, {}, {}).map((f) => f.key);
  assert.ok(keys("senior").includes("pathway"));
  assert.ok(!keys("pre-school").includes("pathway"));
  assert.ok(!keys("pre-school").includes("learnerNumber"));

  // Name and date of birth cannot be turned off, and rubbish is dropped
  assert.deepEqual(
    cleanRuleOverrides({
      childName: { primary: "hidden" },
      gender: { primary: "hidden", junior: "sometimes" },
      bloodGroup: { primary: "required" },
    }),
    { gender: { primary: "hidden" } }
  );
  assert.deepEqual(cleanAnswers({ childName: "  Ann ", bloodGroup: "x", gender: "Other" }), {
    childName: "Ann",
  });

  // Beginning the second parent means finishing them, except the email
  const g2Phone = APPLICATION_FIELDS.find((f) => f.key === "g2Phone")!;
  const g2Email = APPLICATION_FIELDS.find((f) => f.key === "g2Email")!;
  assert.equal(isFieldRequired(g2Phone, "primary", {}, {}), false);
  assert.equal(isFieldRequired(g2Phone, "primary", {}, { g2Name: "Peter" }), true);
  assert.equal(isFieldRequired(g2Email, "primary", {}, { g2Name: "Peter" }), false);

  const problems = findAnswerProblems(
    "primary",
    {},
    { ...GOOD_ANSWERS, g1Name: "Grace", g1Phone: "0700", dateOfBirth: "2019-02-31" }
  );
  assert.deepEqual(Object.keys(problems).sort(), ["dateOfBirth", "g1Phone"]);
});

test("starting on the website: record, consent, each stage recorded, link stored only as a hash", async () => {
  const email = randEmail();
  const s = await start({ email });
  assert.equal(s.linkWillBeEmailed, true);
  assert.match(s.path, /^\/apply\/[\w-]{43}$/);
  assert.equal(await stageOf(s.app.id), "application_started");

  const changes = await db
    .select()
    .from(stageChanges)
    .where(eq(stageChanges.applicationId, s.app.id))
    .orderBy(asc(stageChanges.createdAt));
  assert.deepEqual(
    changes.map((c) => c.toStage).filter((t) => t !== "new"),
    ["contacted", "qualified", "application_started"]
  );
  const [app] = await db.select().from(applications).where(eq(applications.id, s.app.id));
  assert.equal(app.firstRespondedAt, null, "the form must not stop the response clock");

  const [form] = await db
    .select()
    .from(applicationForms)
    .where(eq(applicationForms.applicationId, s.app.id));
  assert.equal(form.status, "in_progress");
  assert.ok(!JSON.stringify(form).includes(s.token));

  const [consent] = await db
    .select({ version: consents.wordingVersion, text: consents.wordingText })
    .from(consents)
    .innerJoin(guardians, eq(guardians.id, consents.guardianId))
    .where(eq(guardians.familyId, s.app.familyId));
  assert.equal(consent.version, "web-application-v1");
  assert.match(consent.text, /application for a school place/);

  // The email waits for a person, and does not hold the link
  const [msg] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.applicationId, s.app.id));
  assert.equal(msg.status, "queued");
  assert.equal(msg.releasedBy, null);
  assert.equal(msg.toEmail, email);
  assert.ok(msg.body.includes(APPLICATION_LINK_MARKER));
  assert.ok(!msg.body.includes("/apply/"));

  const history = await db
    .select()
    .from(activities)
    .where(eq(activities.applicationId, s.app.id));
  assert.ok(!JSON.stringify(history).includes(s.token));
});

test("saving and coming back: answers are kept, prefilled values stay, only changes are sent", async () => {
  const s = await start();
  await saveFormAsFamily(s.token, { gender: "Boy", currentSchool: "Sunrise" });
  await saveFormAsFamily(s.token, { currentSchool: "Sunrise Academy", religion: "Methodist" });
  const view = await getFormForFamily(s.token);
  assert.equal(view.answers.childName, "Brian Kamau");
  assert.equal(view.answers.g1Name, "Grace Wanjiru");
  assert.equal(view.answers.gender, "Boy");
  assert.equal(view.answers.currentSchool, "Sunrise Academy");
  assert.ok(!("religion" in view.answers));

  // Clearing a prefilled answer keeps it empty
  await saveFormAsFamily(s.token, { childName: "" });
  assert.equal((await getFormForFamily(s.token)).answers.childName, "");

  const names = view.documents.map((d) => d.name).join(" ");
  assert.doesNotMatch(names, /immuni|offer letter/i);
});

test("links: wrong, expired, turned off and closed ones do not open; saving extends the 30 days", async () => {
  const s = await start();
  await assert.rejects(getFormForFamily("x".repeat(43)), failsWith(404));
  await assert.rejects(getFormForFamily("short"), failsWith(404));

  const setExpiry = (at: Date) =>
    db
      .update(applicationForms)
      .set({ linkExpiresAt: at })
      .where(eq(applicationForms.applicationId, s.app.id));
  await setExpiry(new Date(Date.now() + 60_000));
  await saveFormAsFamily(s.token, { gender: "Boy" });
  const [form] = await db
    .select()
    .from(applicationForms)
    .where(eq(applicationForms.applicationId, s.app.id));
  assert.ok(form.linkExpiresAt!.getTime() > Date.now() + 29 * 86_400_000);

  await setExpiry(new Date(Date.now() - 1000));
  await assert.rejects(getFormForFamily(s.token), failsWith(410));
  await assert.rejects(saveFormAsFamily(s.token, { gender: "Girl" }), failsWith(410));

  // Staff give out the same link again, then turn it off, and the next one is different
  const head = await staff("head_of_admissions");
  const again = await copyLinkAsStaff(s.app.id, head);
  assert.equal(tokenOf(again.url), s.token);
  await turnOffLinkAsStaff(s.app.id, head);
  await assert.rejects(getFormForFamily(s.token), failsWith(404));
  const fresh = tokenOf((await copyLinkAsStaff(s.app.id, head)).url);
  assert.notEqual(fresh, s.token);
  assert.equal((await getFormForFamily(fresh)).answers.gender, "Boy");

  await db.update(applications).set({ stage: "lost" }).where(eq(applications.id, s.app.id));
  await assert.rejects(getFormForFamily(fresh), failsWith(404));
});

test("sending: checks answers, updates the child, never overwrites a guardian's contact, adds the second", async () => {
  const s = await start({ email: randEmail() });
  await assert.rejects(submitFormAsFamily(s.token, AGREED), (err: unknown) => {
    assert.ok(err instanceof ApplicationFormError);
    assert.ok(err.problems?.dateOfBirth);
    return true;
  });
  await assert.rejects(
    submitFormAsFamily(s.token, { ...AGREED, agreed: false }),
    failsWith(400)
  );

  const answers = {
    ...GOOD_ANSWERS,
    g1Phone: "0711 222 333",
    g2Name: "Peter Kamau",
    g2Relationship: "Father",
    g2Phone: randPhone(),
    siblingAtMec: "yes",
    siblingDetails: "Joy, Grade 5",
  };
  const [first, second] = await Promise.all([
    submitFormAsFamily(s.token, { ...AGREED, answers }),
    submitFormAsFamily(s.token, { ...AGREED, answers }).catch((err) => err),
  ]);
  assert.equal(first.reference, s.app.reference);
  assert.equal(second.reference, s.app.reference, "a double press is harmless");

  const [child] = await db.select().from(children).where(eq(children.id, s.app.childId));
  assert.equal(child.name, "Brian Kamau Wanjiru");
  assert.equal(child.dateOfBirth, "2019-04-12");

  const people = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, s.app.familyId))
    .orderBy(asc(guardians.createdAt));
  assert.equal(people.length, 2, "the second parent is added once and the emergency contact is not");
  assert.equal(people[0].phonePrimary, `+254${s.phone.slice(1)}`);
  assert.equal(people[0].relationship, "Mother");
  assert.equal(people[1].name, "Peter Kamau");

  const sentNotes = await db
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.applicationId, s.app.id),
        eq(activities.summary, "Application form sent by Grace Wanjiru")
      )
    );
  assert.equal(sentNotes.length, 1);
  assert.match(sentNotes[0].body!, /different phone/);
  assert.match(sentNotes[0].body!, /Joy, Grade 5/);

  const declarations = await db
    .select()
    .from(consents)
    .where(
      and(
        eq(consents.guardianId, people[0].id),
        eq(consents.wordingVersion, "application-declaration-v1")
      )
    );
  assert.equal(declarations.length, 1);

  // Documents are missing: the stage waits, and the owner is told what to ask for
  assert.equal(await stageOf(s.app.id), "application_started");
  const open = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.applicationId, s.app.id), eq(tasks.status, "open")));
  assert.ok(open.some((t) => /ask for the birth certificate/i.test(t.title)), JSON.stringify(open));
  const alerts = await db
    .select()
    .from(inAppAlerts)
    .where(eq(inAppAlerts.applicationId, s.app.id));
  assert.equal(alerts.filter((a) => /form has arrived/.test(a.message)).length, 1);

  // Afterwards the link gives nothing away and takes no more answers
  const after = await getFormForFamily(s.token);
  assert.deepEqual(after.answers, {});
  await assert.rejects(saveFormAsFamily(s.token, { gender: "Girl" }), failsWith(409));

  // The last document completes the application
  const needed = await neededNow(s.token);
  assert.ok(needed.length >= 1);
  for (const [i, doc] of needed.entries()) {
    assert.equal(await stageOf(s.app.id), "application_started", `before document ${i}`);
    await upload(s.token, doc.documentTypeId);
  }
  assert.equal(await stageOf(s.app.id), "application_complete");
});

test("documents: a rejected one shows its reason, a checked one is locked, odd files are refused", async () => {
  const s = await start();
  const birth = await docTypeId("birth_certificate");
  await upload(s.token, birth);
  const current = and(
    eq(documents.applicationId, s.app.id),
    eq(documents.documentTypeId, birth),
    eq(documents.isCurrent, true)
  );
  const [doc] = await db.select().from(documents).where(current);
  assert.equal(doc.uploadedByFamily, true);
  assert.equal(doc.uploadedBy, null);

  await db
    .update(documents)
    .set({ status: "rejected", rejectionReason: "Too blurred to read" })
    .where(current);
  const shown = (await getFormForFamily(s.token)).documents.find((d) => d.documentTypeId === birth);
  assert.equal(shown?.rejectionReason, "Too blurred to read");
  await upload(s.token, birth);
  await db.update(documents).set({ status: "verified" }).where(current);
  await assert.rejects(upload(s.token, birth), failsWith(400));

  await assert.rejects(
    uploadDocumentAsFamily(s.token, {
      documentTypeId: await docTypeId("passport_photo"),
      originalFilename: "virus.pdf",
      buffer: Buffer.from("MZ not a pdf"),
    }),
    /Only PDF, JPG, and PNG/
  );
  await assert.rejects(upload(s.token, await docTypeId("immunisation_record")), failsWith(400));

  const head = await staff("head_of_admissions");
  const record = await getFamilyRecord(s.app.familyId, head);
  const row = record.children[0].documents.find((d) => d.documentTypeId === birth);
  assert.equal(row?.uploadedByName, "Family (application form)");
});

test("staff fill the form in, complete it with their own upload, and can reopen it", async () => {
  const s = await start();
  const head = await staff("head_of_admissions");
  assert.equal((await getFormForStaff(s.app.id, head)).familyId, s.app.familyId);
  await saveFormAsStaff(s.app.id, GOOD_ANSWERS, head);
  await submitFormAsStaff(s.app.id, AGREED, head);

  const [consent] = await db
    .select()
    .from(consents)
    .innerJoin(guardians, eq(guardians.id, consents.guardianId))
    .where(eq(guardians.familyId, s.app.familyId))
    .orderBy(desc(consents.createdAt))
    .limit(1);
  assert.equal(consent.consents.channel, "staff_recorded");
  assert.equal(consent.consents.capturedBy, head.id);

  for (const doc of await neededNow(s.token)) {
    await uploadApplicationDocument({
      familyId: s.app.familyId,
      applicationId: s.app.id,
      documentTypeId: doc.documentTypeId,
      originalFilename: "scan.pdf",
      buffer: PDF,
      actor: head,
    });
  }
  assert.equal(await stageOf(s.app.id), "application_complete");

  await reopenFormAsStaff(s.app.id, head);
  assert.equal(await stageOf(s.app.id), "application_complete");
  assert.equal((await getFormForFamily(s.token)).answers.gender, "Boy");
  await submitFormAsFamily(s.token, { ...AGREED, answers: { currentGrade: "Grade 1" } });
  const { answers } = await getAnswersForStaff(s.app.id, head);
  assert.equal(answers.find((a) => a.key === "currentGrade")?.value, "Grade 1");
});

test("who may see and use forms", async () => {
  const s = await start();
  const head = await staff("head_of_admissions");
  const officers = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admissions_officer"), eq(users.status, "active")));
  const [app] = await db.select().from(applications).where(eq(applications.id, s.app.id));

  for (const role of ["front_office", "marketing", "leadership"] as const) {
    const user = await staff(role);
    await assert.rejects(getAnswersForStaff(s.app.id, user), ForbiddenError, role);
    await assert.rejects(copyLinkAsStaff(s.app.id, user), ForbiddenError, role);
    await assert.rejects(getFormForStaff(s.app.id, user), ForbiddenError, role);
    await assert.rejects(saveFieldRules({}, user), ForbiddenError, role);
  }
  const other = officers.find((o) => o.id !== app.ownerId);
  if (other && app.ownerId) {
    const rows = await db.select().from(users).where(eq(users.id, other.id));
    await assert.rejects(getAnswersForStaff(s.app.id, rows[0] as unknown as SessionUser), ForbiddenError);
  }
  const record = await getFamilyRecord(s.app.familyId, head);
  const summary = record.children[0].applicationForm;
  assert.equal(summary?.status, "in_progress");
  assert.ok(!JSON.stringify(record).includes(s.token));
});

test("the emailed link: refused without its marker, real only in the sent email", async () => {
  const head = await staff("head_of_admissions");
  const s = await start({ email: randEmail() });
  const waiting = await emailLinkAsStaff(s.app.id, head);
  assert.equal(waiting.alreadyWaiting, true, "no second draft while one is waiting");

  const [msg] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.applicationId, s.app.id));
  const release = async () => {
    const [current] = await db
      .select()
      .from(outboundMessages)
      .where(eq(outboundMessages.id, msg.id));
    return releaseOutboundMessage(
      msg.id,
      { expectedContentHash: current.contentHash ?? undefined, overrideQuietHours: true, overrideReason: "Testing the link" },
      head
    );
  };
  await editOutboundMessage(msg.id, { subject: msg.subject, body: "Hello" }, head);
  await assert.rejects(release(), /form link is missing/);

  await editOutboundMessage(msg.id, { subject: msg.subject, body: msg.body }, head);
  await release();
  const [after] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, msg.id));
  assert.ok(!after.body.includes(s.token), "the queue and history never hold the link");
  if (after.status === "sent") {
    const sent = await db.select().from(emailOutbox).where(eq(emailOutbox.toEmail, msg.toEmail!));
    assert.ok(JSON.stringify(sent).includes("/apply/"));
  }
});

test("from an enquiry, for a sibling, and with follow-up emails running", async () => {
  const place = await pickPlace();
  const draftToken = randToken();
  const phone = randPhone();
  const email = randEmail();
  const enquiry = await submitPublicEnquiry({
    draftToken,
    admissionsConsent: true,
    name: "Grace Wanjiru",
    phone,
    email,
    childName: "Brian",
    replyPreference: "call",
    sectionSlug: "primary",
    gradeValue: place.gradeId,
    intakeValue: place.intakeId,
  });
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.reference, enquiry.reference));

  const head = await staff("head_of_admissions");
  const [seq] = await db
    .select()
    .from(sequences)
    .where(eq(sequences.category, "service"))
    .limit(1);
  await updateSequence(seq.id, { isActive: true }, head);
  const [guardian] = await db.select().from(guardians).where(eq(guardians.familyId, app.familyId));
  await startSequenceForApplication(
    { familyId: app.familyId, applicationId: app.id, sequenceId: seq.id, guardianId: guardian.id },
    head
  );

  const started = await startApplicationFromEnquiry(draftToken);
  const token = tokenOf(started.path);
  assert.equal((await getFormForFamily(token)).reference, enquiry.reference);
  await assert.rejects(startApplicationFromEnquiry(randToken()), failsWith(404));
  const [enrolment] = await db
    .select()
    .from(sequenceEnrolments)
    .where(eq(sequenceEnrolments.applicationId, app.id));
  assert.equal(enrolment.status, "stopped", "beginning the form stops follow-up emails");
  await updateSequence(seq.id, { isActive: seq.isActive }, head);

  const sibling = await start({ sameFamilyToken: await getSiblingToken(token), phone });
  assert.equal(sibling.app.familyId, app.familyId);
  assert.notEqual(sibling.app.childId, app.childId);
});

test("a form begun with another form's sibling token shows and changes nothing on the record", async () => {
  const email = randEmail();
  const first = await start({ email });
  const [family] = await db.select().from(families).where(eq(families.id, first.app.familyId));
  const recordId = family.primaryGuardianId!;
  await db
    .update(guardians)
    .set({ name: "Recorded Parent", relationship: "Mother", estate: "Secret Estate" })
    .where(eq(guardians.id, recordId));
  const sameFamilyToken = await getSiblingToken(first.token);
  const secrets = ["Recorded Parent", "Mother", "Secret Estate", email, first.phone.slice(-9)];
  const showsNothing = async (token: string) => {
    const seen = JSON.stringify(await getFormForFamily(token));
    for (const secret of secrets) assert.ok(!seen.includes(secret), `the link shows ${secret}`);
  };

  // Straight from /apply, as someone holding a stray link could
  const stranger = await start({ sameFamilyToken });
  assert.equal(stranger.app.familyId, first.app.familyId, "still joins the family");
  assert.equal(stranger.linkWillBeEmailed, false, "says nothing about an email on record");
  await showsNothing(stranger.token);
  const view = await getFormForFamily(stranger.token);
  assert.equal(view.answers.g1Name, "Grace Wanjiru");
  assert.equal(view.answers.g1Phone, stranger.phone);

  // By way of an enquiry for another child
  const draftToken = randToken();
  const place = await pickPlace();
  await submitPublicEnquiry({
    draftToken,
    sameFamilyToken,
    admissionsConsent: true,
    name: "Some Stranger",
    phone: randPhone(),
    childName: "Kim",
    replyPreference: "call",
    sectionSlug: "primary",
    gradeValue: place.gradeId,
    intakeValue: place.intakeId,
  });
  const viaEnquiry = await startApplicationFromEnquiry(draftToken, { name: "Some Stranger" });
  await showsNothing(tokenOf(viaEnquiry.path));
  assert.equal((await getFormForFamily(tokenOf(viaEnquiry.path))).answers.g1Name, "Some Stranger");

  // Saving, sending and opening again reveal nothing, and the record stays as it was
  await db.update(guardians).set({ email: null, estate: null }).where(eq(guardians.id, recordId));
  const before = await db.select().from(guardians).where(eq(guardians.familyId, family.id));
  await saveFormAsFamily(stranger.token, {
    ...GOOD_ANSWERS,
    g1Relationship: "Father",
    g1Email: "stranger@example.com",
    g2Name: "Second Stranger",
    g2Relationship: "Father",
    g2Phone: randPhone(),
  });
  await submitFormAsFamily(stranger.token, AGREED);
  assert.deepEqual(
    await db.select().from(guardians).where(eq(guardians.familyId, family.id)),
    before,
    "no contact detail is changed or added"
  );
  const [sent] = await db
    .select({ body: activities.body })
    .from(activities)
    .where(
      and(
        eq(activities.applicationId, stranger.app.id),
        eq(activities.summary, "Application form sent by Grace Wanjiru")
      )
    );
  assert.match(sent.body ?? "", /stranger@example\.com/);
  assert.match(sent.body ?? "", /Second Stranger.*not added/);
  await db
    .update(guardians)
    .set({ email, estate: "Secret Estate" })
    .where(eq(guardians.id, recordId));
  await reopenFormAsStaff(stranger.app.id, await staff("head_of_admissions"));
  await showsNothing(stranger.token);
});

test("a form that staff opened from the record cannot be claimed from an enquiry", async () => {
  const head = await staff("head_of_admissions");
  const first = await start();
  const draftToken = randToken();
  const place = await pickPlace();
  const enquiry = await submitPublicEnquiry({
    draftToken,
    sameFamilyToken: await getSiblingToken(first.token),
    admissionsConsent: true,
    name: "Some Stranger",
    phone: randPhone(),
    childName: "Kim",
    replyPreference: "call",
    sectionSlug: "primary",
    gradeValue: place.gradeId,
    intakeValue: place.intakeId,
  });
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.reference, enquiry.reference));
  const staffView = await getFormForStaff(app.id, head);
  assert.equal(staffView.answers.g1Name, "Grace Wanjiru", "staff still start from the record");
  await assert.rejects(startApplicationFromEnquiry(draftToken), failsWith(409));
});

test("the first link staff give out for a known family replaces the visitor's", async () => {
  const head = await staff("head_of_admissions");
  const first = await start({ email: randEmail() });
  const sameFamilyToken = await getSiblingToken(first.token);

  const visitor = await start({ sameFamilyToken });
  const copied = await copyLinkAsStaff(visitor.app.id, head);
  assert.equal(copied.replacedVisitorLink, true);
  await assert.rejects(getFormForFamily(visitor.token), failsWith(404), "the earlier link stops");
  await saveFormAsFamily(tokenOf(copied.url), { placeOfBirth: "Kisumu" });
  await assert.rejects(
    startApplicationFromEnquiry(visitor.draftToken),
    failsWith(409),
    "the visitor's browser tab cannot fetch the new link"
  );
  const again = await copyLinkAsStaff(visitor.app.id, head);
  assert.equal(again.url, copied.url, "the parent's own link is not replaced");
  assert.equal(again.replacedVisitorLink, false);

  // By email, the new link is made when the email goes out
  const other = await start({ sameFamilyToken });
  await emailLinkAsStaff(other.app.id, head);
  await getFormForFamily(other.token);
  const [draft] = await db
    .select()
    .from(outboundMessages)
    .where(
      and(
        eq(outboundMessages.applicationId, other.app.id),
        eq(outboundMessages.messageKind, "application_link")
      )
    );
  await releaseOutboundMessage(
    draft.id,
    {
      expectedContentHash: draft.contentHash ?? undefined,
      overrideQuietHours: true,
      overrideReason: "Testing the link",
    },
    head
  );
  await assert.rejects(getFormForFamily(other.token), failsWith(404));

  // A family new to the school keeps the link it saved
  assert.equal(tokenOf((await copyLinkAsStaff(first.app.id, head)).url), first.token);

  // A link that staff turned off stays off
  await turnOffLinkAsStaff(first.app.id, head);
  await assert.rejects(startApplicationFromEnquiry(first.draftToken), failsWith(409));
});

test("joining two families moves a form to the application that stays, and undo moves it back", async () => {
  const head = await staff("head_of_admissions");
  const source = await start();
  const place = await pickPlace();
  const enquiryToken = randToken();
  await submitPublicEnquiry({
    draftToken: enquiryToken,
    admissionsConsent: true,
    name: "Grace W",
    phone: randPhone(),
    childName: "Brian Kamau",
    replyPreference: "call",
    sectionSlug: "primary",
    gradeValue: place.gradeId,
    intakeValue: place.intakeId,
  });
  const [target] = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(enquiryToken)));
  await saveFormAsFamily(source.token, { gender: "Boy" });

  const merged = await executeFamilyMerge({
    sourceFamilyId: source.app.familyId,
    targetFamilyId: target.familyId,
    combineChildren: [
      {
        sourceChildId: source.app.childId,
        targetChildId: target.childId,
        keepApplicationByIntake: { [place.intakeId]: target.id },
      },
    ],
    actor: head,
  });
  const view = await getFormForFamily(source.token);
  assert.equal(view.reference, target.reference, "the family's link carries on");
  assert.equal(view.answers.gender, "Boy");

  await undoFamilyMerge({ mergeId: merged.id, actor: head });
  assert.equal((await getFormForFamily(source.token)).reference, source.app.reference);
});

test("religion and health: consent first, encrypted, withheld, restricted, logged and withdrawable", async () => {
  const s = await start();
  const formRow = async () =>
    (await db.select().from(applicationForms).where(eq(applicationForms.applicationId, s.app.id)))[0];
  const SECRET = "Severe peanut allergy";
  const mine = { religion: "Methodist", hasHealthIssues: "yes", healthDetails: SECRET };

  // Nothing is kept before the parent agrees
  await saveFormAsFamily(s.token, mine);
  assert.equal((await formRow()).sensitiveEncrypted, null);

  await saveFormAsFamily(s.token, { sensitiveConsent: "yes", ...mine });
  const row = await formRow();
  assert.ok(row.sensitiveEncrypted);
  assert.doesNotMatch(JSON.stringify(row), /Methodist|peanut/);

  // The link does not show them again
  const view = await getFormForFamily(s.token);
  assert.equal(view.sensitiveSaved, true);
  assert.doesNotMatch(JSON.stringify(view), /Methodist|peanut/);

  await submitFormAsFamily(s.token, { ...AGREED, answers: GOOD_ANSWERS });
  const head = await staff("head_of_admissions");
  const general = await getAnswersForStaff(s.app.id, head);
  assert.equal(general.hasReligionHealth, true);
  const record = await getFamilyRecord(s.app.familyId, head);
  const notes = await db.select().from(activities).where(eq(activities.familyId, s.app.familyId));
  const todo = await db.select().from(tasks).where(eq(tasks.familyId, s.app.familyId));
  const alerts = await db
    .select()
    .from(inAppAlerts)
    .where(eq(inAppAlerts.applicationId, s.app.id));
  assert.doesNotMatch(JSON.stringify([general, record, notes, todo, alerts]), /Methodist|peanut/);

  const read = await getReligionHealthForStaff(s.app.id, head);
  assert.deepEqual(
    read.answers.map((a) => a.value),
    ["Methodist", "Yes", SECRET]
  );
  const logs = await db.select().from(auditLogs).where(eq(auditLogs.entityId, s.app.id));
  assert.equal(
    logs.filter((l) => l.action === "application_form.religion_health_read" && l.userId === head.id)
      .length,
    1
  );
  assert.doesNotMatch(JSON.stringify(logs), /Methodist|peanut/);
  for (const role of ["front_office", "marketing", "leadership"] as const) {
    await assert.rejects(getReligionHealthForStaff(s.app.id, await staff(role)), ForbiddenError);
  }
  const [app] = await db.select().from(applications).where(eq(applications.id, s.app.id));
  const officers = await db.select().from(users).where(eq(users.role, "admissions_officer"));
  const other = officers.find((o) => o.id !== app.ownerId && o.status === "active");
  assert.ok(other, "the seed has a second officer");
  await assert.rejects(
    getReligionHealthForStaff(s.app.id, other as unknown as SessionUser),
    ForbiddenError
  );

  // Taking the consent back deletes the answers and is recorded
  await reopenFormAsStaff(s.app.id, head);
  await saveFormAsFamily(s.token, { sensitiveConsent: "" });
  assert.equal((await formRow()).sensitiveEncrypted, null);
  const ledger = await db
    .select({ action: consents.action })
    .from(consents)
    .innerJoin(guardians, eq(guardians.id, consents.guardianId))
    .where(
      and(eq(guardians.familyId, s.app.familyId), eq(consents.purpose, "child_religion_health"))
    )
    .orderBy(asc(consents.createdAt));
  assert.deepEqual(
    ledger.map((l) => l.action),
    ["given", "withdrawn"]
  );
  // The form can be sent without them
  await submitFormAsFamily(s.token, AGREED);
});

test("the school's question rules apply to open forms", async () => {
  const head = await staff("head_of_admissions");
  const s = await start();
  try {
    await saveFieldRules({ gender: { primary: "hidden" }, hobbies: { primary: "required" } }, head);
    const { gender, ...rest } = GOOD_ANSWERS;
    assert.ok(gender);
    await assert.rejects(submitFormAsFamily(s.token, { ...AGREED, answers: rest }), (err: unknown) => {
      assert.ok(err instanceof ApplicationFormError);
      assert.deepEqual(Object.keys(err.problems ?? {}), ["hobbies"]);
      return true;
    });
    await submitFormAsFamily(s.token, { ...AGREED, answers: { hobbies: "Chess" } });
  } finally {
    await db.delete(systemSettings).where(eq(systemSettings.key, "application_form_rules"));
  }
});
