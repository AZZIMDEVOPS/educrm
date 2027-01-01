import "../src/db/load-env";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import ExcelJS from "exceljs";
import { and, eq } from "drizzle-orm";
import { db, pool } from "../src/db";
import {
  activities,
  applications,
  emailOptOuts,
  families,
  guardians,
  inAppAlerts,
  inboundEmails,
  tasks,
  users,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import { listFamilies } from "../src/server/services/family-service";
import {
  promoteInboundEmailToNewEnquiry,
  simulateFakeInboundEmail,
} from "../src/server/services/inbound-email-service";
import {
  attemptDispatchMessage,
  draftOutboundMessage,
  releaseOutboundMessage,
} from "../src/server/services/message-service";
import { getMyDayData } from "../src/server/services/my-day-service";
import {
  commitParentImport,
  exportReferralCodes,
  listReferralCodes,
  ParentImportError,
  previewParentImport,
  removeImportedParent,
} from "../src/server/services/parent-import-service";
import { hashDraftToken, submitPublicEnquiry } from "../src/server/services/public-enquire-service";

after(() => pool.end());

const digits = () => String(crypto.randomInt(10000000, 99999999));
const tag = () => crypto.randomBytes(4).toString("hex");
const csv = (...lines: string[]) => Buffer.from(lines.join("\n"), "utf8");

/** Column positions: first parent, then an optional second one. */
const cols = (
  name: number,
  phone: number,
  email: number | null = null,
  name2: number | null = null,
  phone2: number | null = null,
  email2: number | null = null
) => ({ name, phone, email, name2, phone2, email2 });

async function admin(): Promise<SessionUser> {
  const [u] = await db.select().from(users).where(eq(users.role, "super_admin")).limit(1);
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: "super_admin",
    sectionSlugs: [],
    totpEnabled: true,
    sessionId: crypto.randomUUID(),
    twoFactorVerified: true,
  };
}

async function byPhone(phone: string) {
  const [g] = await db.select().from(guardians).where(eq(guardians.phonePrimary, phone)).limit(1);
  return g;
}

test("An Excel file is read as schools really keep it, and importing twice adds nobody twice", async () => {
  const actor = await admin();
  const [a, b, c] = [digits(), digits(), digits()];
  const t = tag();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Parents");
  ws.addRow(["Adm No", "Parent Name", "Mobile No.", "E-mail"]);
  ws.addRow([1, `Test Njeri ${t}`, Number(`7${a}`), { text: `N.${t}@Example.com`, hyperlink: `mailto:n.${t}@example.com` }]);
  ws.addRow([2, `Test Otieno ${t}`, `07${b} / 07${c}`, ""]);
  ws.addRow([]);
  ws.addRow([3, `Test Copy ${t}`, `+2547${a}`, ""]);
  ws.addRow([4, `Test Nophone ${t}`, "n/a", ""]);
  ws.addRow([5, "", `07${digits()}`, ""]);
  ws.addRow([6, `Test Bademail ${t}`, `07${digits()}`, "not-an-email"]);
  const file = Buffer.from(await wb.xlsx.writeBuffer());

  const preview = await previewParentImport(file);
  assert.deepEqual(preview.columns, cols(1, 2, 3));
  assert.equal(preview.newParents, 2);
  assert.deepEqual(
    preview.problems.map((p) => [p.row, p.reason]),
    [
      [5, "Same phone number as row 2."],
      [6, "No valid phone number."],
      [7, "No name."],
      [8, "The email address is not valid."],
    ]
  );
  assert.equal(await byPhone(`+2547${a}`), undefined, "a preview saves nothing");

  const first = await commitParentImport(file, preview.columns, actor);
  assert.deepEqual(first, { added: 2, codesGivenToExisting: 0, skipped: 4 });
  const njeri = await byPhone(`+2547${a}`);
  assert.match(njeri.referralCode ?? "", /^[2-9A-HJKMNP-Z]{6}$/);
  assert.equal(njeri.email, `n.${t}@example.com`);
  assert.equal((await byPhone(`+2547${b}`)).phoneSecondary, `+2547${c}`);

  const again = await commitParentImport(file, preview.columns, actor);
  assert.equal(again.added, 0);
  assert.equal((await byPhone(`+2547${a}`)).referralCode, njeri.referralCode);
});

test("CSV files work with semicolons and without headings, and other files are refused", async () => {
  const semi = await previewParentImport(csv("\uFEFFName;Phone", `Test Wafula;07${digits()}`));
  assert.equal(semi.newParents, 1);
  const bare = await previewParentImport(csv(`Test Wafula,07${digits()}`, `Test Kiptoo,07${digits()}`));
  assert.deepEqual(bare.headings, ["Column 1", "Column 2"]);
  assert.equal(bare.newParents, 2);

  await assert.rejects(() => previewParentImport(Buffer.from("PK not really a workbook")), ParentImportError);
  await assert.rejects(() => previewParentImport(Buffer.from("")), ParentImportError);
  await assert.rejects(
    () => previewParentImport(csv("Name,Phone", "A B,0700000000"), cols(0, 0, null)),
    ParentImportError
  );
});

test("Parents already in MEC ONE get a code without a second record, and doubtful matches are left alone", async () => {
  const actor = await admin();
  const t = tag();
  const phone = `07${digits()}`;
  await submitPublicEnquiry({
    draftToken: crypto.randomBytes(24).toString("hex"),
    admissionsConsent: true,
    name: `Test Existing ${t}`,
    phone,
    email: `e.${t}@example.com`,
    sectionSlug: "primary",
    gradeValue: "Not sure yet",
    intakeValue: "Not sure yet",
  });
  const file = csv(
    "Name,Phone,Email",
    `Test Existing ${t},${phone},`,
    `Test Same Email ${t},07${digits()},E.${t}@example.com`
  );
  const res = await commitParentImport(file, cols(0, 1, 2), actor);
  assert.deepEqual(res, { added: 0, codesGivenToExisting: 1, skipped: 1 });
  const rows = await db.select().from(guardians).where(eq(guardians.phonePrimary, `+254${phone.slice(1)}`));
  assert.equal(rows.length, 1);
  assert.ok(rows[0].referralCode);
});

test("Imported parents stay out of the Families list, can refer, and can be removed until they enquire", async () => {
  const actor = await admin();
  const t = tag();
  const [d1, d2] = [digits(), digits()];
  await commitParentImport(
    csv("Name,Phone", `Test Referrer ${t},07${d1}`, `Test Leaver ${t},07${d2}`),
    cols(0, 1, null),
    actor
  );
  assert.equal((await listFamilies({ q: t }, actor)).length, 0);

  const listed = await listReferralCodes({ q: t });
  assert.equal(listed.total, 2);
  assert.ok(listed.rows.every((r) => r.canRemove && r.referredFamilies === 0));

  const referrer = await byPhone(`+2547${d1}`);
  const draftToken = crypto.randomBytes(24).toString("hex");
  await submitPublicEnquiry({
    draftToken,
    admissionsConsent: true,
    name: "Test Friend",
    phone: `07${digits()}`,
    sectionSlug: "primary",
    gradeValue: "Not sure yet",
    intakeValue: "Not sure yet",
    attribution: { referralCodeParam: referrer.referralCode! },
  });
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.draftTokenHash, hashDraftToken(draftToken)));
  assert.equal(app.referredByGuardianId, referrer.id);
  assert.equal((await listReferralCodes({ q: referrer.referralCode! })).rows[0].referredFamilies, 1);

  const leaver = await byPhone(`+2547${d2}`);
  await removeImportedParent(leaver.id, actor);
  assert.equal(await byPhone(`+2547${d2}`), undefined);

  const [enquirer] = await db.select().from(guardians).where(eq(guardians.familyId, app.familyId));
  await assert.rejects(() => removeImportedParent(enquirer.id, actor), ParentImportError);
  const [kept] = await db.select().from(families).where(eq(families.id, app.familyId));
  assert.ok(kept);
});

test("A code stays listed after its parent is combined into another record", async () => {
  const actor = await admin();
  const t = tag();
  const [d1, d2] = [digits(), digits()];
  await commitParentImport(
    csv("Name,Phone", `Test Old ${t},07${d1}`, `Test Kept ${t},07${d2}`),
    cols(0, 1, null),
    actor
  );
  const old = await byPhone(`+2547${d1}`);
  const kept = await byPhone(`+2547${d2}`);
  await db.update(guardians).set({ referralCode: null }).where(eq(guardians.id, kept.id));
  await db.update(guardians).set({ mergedIntoGuardianId: kept.id }).where(eq(guardians.id, old.id));
  const { rows } = await listReferralCodes({ q: old.referralCode! });
  assert.deepEqual(rows.map((r) => [r.guardianId, r.code]), [[kept.id, old.referralCode]]);
});

test("A stop request made earlier is respected, and names cannot become formulas in the export", async () => {
  const actor = await admin();
  const t = tag();
  const email = `stopped.${t}@example.com`;
  await db.insert(emailOptOuts).values({ emailNormalised: email });
  const d = digits();
  await commitParentImport(
    csv("Name,Phone,Email", `=Test Stopped ${t},07${d},${email}`),
    cols(0, 1, 2),
    actor
  );
  const [g] = await db
    .select()
    .from(guardians)
    .where(and(eq(guardians.email, email), eq(guardians.optedOutAll, true)));
  assert.ok(g);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await exportReferralCodes(actor)) as unknown as ArrayBuffer);
  let row: unknown[] = [];
  wb.worksheets[0].eachRow((r) => {
    if (r.getCell(4).value === g.referralCode) row = [r.getCell(1).value, r.getCell(2).value];
  });
  assert.deepEqual(row, [`'=Test Stopped ${t}`, `07${d}`]);
});

test("The real headings are found under a title, merged or not", async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Parents");
  ws.addRow(["MEC current parents 2027"]);
  ws.mergeCells("A1:D1");
  ws.addRow(["Printed 12 Jan 2027"]);
  ws.addRow([]);
  ws.addRow(["Adm No", "Parent Name", "Mobile", "Email"]);
  ws.addRow([1, "Test Njeri", `07${digits()}`, ""]);
  const preview = await previewParentImport(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.deepEqual(preview.headings, ["Adm No", "Parent Name", "Mobile", "Email"]);
  assert.deepEqual(preview.columns, cols(1, 2, 3));
  assert.deepEqual([preview.newParents, preview.problemCount], [1, 0]);

  const fromCsv = await previewParentImport(
    csv("Parents, guardians and phone numbers 2027", "Student Name;Parent Name;Phone", `Test Child;Test Njeri;07${digits()}`)
  );
  assert.deepEqual(fromCsv.columns, cols(1, 2));
  assert.equal(fromCsv.sample[0].name, "Test Njeri");
});

test("Pictures are refused, and CSV files are read in the encodings Excel uses", async () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex");
  for (const bad of [png, Buffer.from("%PDF-1.7 abc"), Buffer.from("<html><table>")]) {
    await assert.rejects(() => previewParentImport(bad), /not a spreadsheet/);
  }
  const text = `Name\tPhone\r\nTest Zoë\t07${digits()}\r\n`;
  const le = Buffer.from(text, "utf16le");
  const files = [
    Buffer.concat([Buffer.from([0xff, 0xfe]), le]),
    le,
    Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(le).swap16()]),
    Buffer.from(text, "latin1"),
  ];
  for (const file of files) {
    const preview = await previewParentImport(file);
    assert.deepEqual(preview.headings, ["Name", "Phone"]);
    assert.equal(preview.sample[0].name, "Test Zoë");
  }
});

test("Father and mother in one row become two parents of one family", async () => {
  const actor = await admin();
  const [f1, m1, m2, f3, late] = [digits(), digits(), digits(), digits(), digits()];
  const t = tag();
  const headings = "Father name,Mother name,Father phone,Mother phone,Mother email";
  const file = csv(
    headings,
    `Baba Kamau${t},Mama Kamau${t},07${f1},07${m1},m.${t}@example.com`,
    `,Mama Pekee${t},,07${m2},`,
    `Baba Pekee${t},,07${f3},,`,
    `Baba Simu${t},Mama Bila${t},07${digits()},,`
  );
  const preview = await previewParentImport(file);
  assert.deepEqual(preview.columns, cols(0, 2, null, 1, 3, 4));
  assert.deepEqual(preview.unusedColumns, []);
  assert.equal(preview.newParents, 5);
  assert.deepEqual(preview.problems.map((p) => [p.row, p.name]), [[5, `Mama Bila${t}`]]);

  await assert.rejects(
    () => commitParentImport(file, { ...preview.columns, phone2: null }, actor),
    ParentImportError
  );
  assert.equal((await commitParentImport(file, preview.columns, actor)).added, 5);
  const [father, mother] = [await byPhone(`+2547${f1}`), await byPhone(`+2547${m1}`)];
  assert.equal(father.familyId, mother.familyId);
  assert.equal(father.email, null);
  assert.equal(mother.email, `m.${t}@example.com`);
  assert.notEqual(father.referralCode, mother.referralCode);

  // The mother of an already imported father joins his family.
  const later = csv(headings, `Baba Pekee${t},Mama Baadaye${t},07${f3},07${late},`);
  assert.equal((await commitParentImport(later, preview.columns, actor)).added, 1);
  assert.equal((await byPhone(`+2547${late}`)).familyId, (await byPhone(`+2547${f3}`)).familyId);

  // Removing one parent keeps the other; the family goes with the last one.
  await removeImportedParent(father.id, actor);
  const [family] = await db.select().from(families).where(eq(families.id, mother.familyId));
  assert.equal(family.primaryGuardianId, mother.id);
  await removeImportedParent(mother.id, actor);
  assert.equal((await db.select().from(families).where(eq(families.id, mother.familyId))).length, 0);
});

test("Columns for a third parent are pointed out", async () => {
  const preview = await previewParentImport(
    csv(
      "Father,Father phone,Mother,Mother phone,Guardian,Guardian phone",
      `Test A,07${digits()},Test B,07${digits()},Test C,07${digits()}`
    )
  );
  assert.deepEqual(preview.columns, cols(0, 1, null, 2, 3));
  assert.deepEqual(preview.unusedColumns, ["Guardian", "Guardian phone"]);
});

test("A phone number with another name in MEC ONE is listed and gets no code", async () => {
  const actor = await admin();
  const t = tag();
  const enquire = async (name: string) => {
    const phone = `07${digits()}`;
    await submitPublicEnquiry({
      draftToken: crypto.randomBytes(24).toString("hex"),
      admissionsConsent: true,
      name,
      phone,
      sectionSlug: "primary",
      gradeValue: "Not sure yet",
      intakeValue: "Not sure yet",
    });
    return phone;
  };
  const other = await enquire(`Otieno Unfinished${t}`);
  const same = await enquire(`Mary Wanjiku Njeri${t}`);
  const file = csv(
    "Father name,Father phone,Mother name,Mother phone",
    `Imp Abroad${t},${other},,`,
    `Mrs. Njeri${t} Mary,${same},Test Second${t},07${digits()}`
  );
  const preview = await previewParentImport(file);
  assert.deepEqual(
    preview.nameDiffers.map((d) => [d.row, d.name, d.recordName]),
    [[2, `Imp Abroad${t}`, `Otieno Unfinished${t}`]]
  );
  assert.equal(preview.alreadyInMecOne, 1);
  // An import never adds people to a family that already has an enquiry.
  assert.match(preview.problems[0].reason, /already has a Family record/);

  const res = await commitParentImport(file, cols(0, 1, null, 2, 3), actor);
  assert.deepEqual(res, { added: 0, codesGivenToExisting: 1, skipped: 2 });
  assert.equal((await byPhone(`+254${other.slice(1)}`)).referralCode, null);
});

async function importParent(name: string, email: string, actor: SessionUser) {
  const phone = `+2547${digits()}`;
  await commitParentImport(csv("Name,Phone,Email", `${name},${phone},${email}`), cols(0, 1, 2), actor);
  return byPhone(phone);
}

test("An email from an imported parent becomes a visible enquiry on their family", async () => {
  const actor = await admin();
  const t = tag();
  const email = `mail.${t}@example.com`;
  const parent = await importParent(`Test Mzazi ${t}`, email, actor);
  const [before] = await db.select().from(families).where(eq(families.id, parent.familyId));
  assert.equal(before.ownerId, null);

  const send = (subject: string) =>
    simulateFakeInboundEmail({ fromEmail: email, fromName: "Other Name", subject, bodyText: "Is there a place in Grade 4?" }, actor);
  await send("A place for my second child");
  const [app] = await db.select().from(applications).where(eq(applications.familyId, parent.familyId));
  assert.equal(app.stage, "new");
  assert.equal(app.firstChannel, "email");
  assert.ok(app.ownerId && app.firstResponseDueAt);
  const [family] = await db.select().from(families).where(eq(families.id, parent.familyId));
  assert.equal(family.ownerId, app.ownerId);
  assert.equal(family.displayName, before.displayName);
  const people = await db.select().from(guardians).where(eq(guardians.familyId, parent.familyId));
  assert.deepEqual(people.map((g) => [g.id, g.name, g.referralCode]), [[parent.id, parent.name, parent.referralCode]]);
  const [task] = await db.select().from(tasks).where(eq(tasks.applicationId, app.id));
  assert.equal(task.ownerId, app.ownerId);
  assert.ok((await listFamilies({ q: t }, actor)).some((f) => f.id === parent.familyId));
  const day = await getMyDayData(actor, { ownerId: "all" });
  assert.ok(day.answerFirst.some((a) => a.familyId === parent.familyId));

  // The next email belongs to the same enquiry.
  await send("One more question");
  assert.equal((await db.select().from(applications).where(eq(applications.familyId, parent.familyId))).length, 1);
  const mails = await db.select().from(inboundEmails).where(eq(inboundEmails.familyId, parent.familyId));
  assert.deepEqual(mails.map((m) => m.applicationId), [app.id, app.id]);
});

test("Turning an email into an enquiry can attach it to an imported parent, with the child's name", async () => {
  const actor = await admin();
  const t = tag();
  const parent = await importParent(`Test Mzazi ${t}`, "", actor);
  const [mail] = await db
    .insert(inboundEmails)
    .values({
      provider: "fake",
      providerMessageId: `other-${t}`,
      fromEmail: `other.${t}@example.com`,
      toEmail: "admissions@example.com",
      subject: "Question",
      bodyText: "Hello",
      receivedAt: new Date(),
      status: "needs_matching",
    })
    .returning();
  await promoteInboundEmailToNewEnquiry(mail.id, actor, {
    phone: parent.phonePrimary,
    email: mail.fromEmail,
    childName: `Test Mtoto ${t}`,
    duplicateResolution: "attach",
    attachFamilyId: parent.familyId,
  });
  const found = await listFamilies({ q: `Mtoto ${t}` }, actor);
  assert.deepEqual(found.map((f) => f.id), [parent.familyId]);
  const [saved] = await db.select().from(inboundEmails).where(eq(inboundEmails.id, mail.id));
  assert.equal(saved.senderNotOnRecord, true);
});

test("A stop word or a bounce from an imported parent is recorded where staff see it", async () => {
  const actor = await admin();
  const t = tag();
  const stopped = await importParent(`Test Stop ${t}`, `stop.${t}@example.com`, actor);
  await simulateFakeInboundEmail({ fromEmail: stopped.email!, subject: "Re: Hello", bodyText: "STOP" }, actor);
  assert.equal((await byPhone(stopped.phonePrimary!)).optedOutAll, true);
  assert.equal((await db.select().from(applications).where(eq(applications.familyId, stopped.familyId))).length, 0);
  assert.equal((await db.select().from(activities).where(eq(activities.familyId, stopped.familyId))).length, 1);

  // Writing again after stopping still becomes an enquiry, answered by phone.
  await simulateFakeInboundEmail({ fromEmail: stopped.email!, subject: "Grade 1", bodyText: "Please call me about Grade 1" }, actor);
  const [call] = await db.select().from(tasks).where(eq(tasks.familyId, stopped.familyId));
  assert.equal(call.type, "call");

  const parent = await importParent(`Test Bounce ${t}`, `bounce.${t}@example.com`, actor);
  const draft = await draftOutboundMessage(
    { familyId: parent.familyId, guardianId: parent.id, subject: "Your code", body: "Hello" },
    actor
  );
  await releaseOutboundMessage(
    draft.id,
    { expectedContentHash: draft.contentHash!, overrideQuietHours: true, overrideReason: "Test bounce" },
    actor
  );
  await attemptDispatchMessage(draft.id, { actor });
  await simulateFakeInboundEmail(
    {
      fromEmail: "mailer-daemon@example.com",
      subject: "Delivery Status Notification (Failure)",
      bodyText: `Status: 5.1.1 User unknown <${parent.email}>`,
      headers: { "X-Bounce-Code": "5.1.1", "X-Failed-Recipients": parent.email! },
    },
    actor
  );
  const alerts = await db.select().from(inAppAlerts).where(eq(inAppAlerts.familyId, parent.familyId));
  assert.ok(alerts.some((a) => /no enquiry yet/.test(a.message)));

  const { rows } = await listReferralCodes({ q: t });
  assert.deepEqual(
    new Map(rows.map((r) => [r.guardianId, r.emailProblem])),
    new Map([
      [stopped.id, "stopped"],
      [parent.id, "bounced"],
    ])
  );
});
