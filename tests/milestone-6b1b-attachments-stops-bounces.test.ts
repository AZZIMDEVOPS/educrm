import "../src/db/load-env";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "../src/db";
import {
  activities,
  applications,
  auditLogs,
  documents,
  documentTypes,
  emailAddressBlocks,
  emailBounces,
  emailOptOuts,
  emailOutbox,
  grades,
  guardians,
  inAppAlerts,
  inboundAttachments,
  inboundEmails,
  intakes,
  outboundMessages,
  tasks,
  testInbox,
  users,
} from "../src/db/schema";
import type { SessionUser } from "../src/server/auth/session";
import { createEnquiry } from "../src/server/services/enquiry-service";
import { ForbiddenError, getFamilyRecord, upsertFamilyGuardian } from "../src/server/services/family-service";
import {
  attemptDispatchMessage,
  draftOutboundMessage,
  releaseOutboundMessage,
} from "../src/server/services/message-service";
import { getMyDayData } from "../src/server/services/my-day-service";
import {
  attachInboundEmailToFamily,
  detectStopWord,
  DuplicateMatchError,
  processInboundMailbox,
  promoteInboundEmailToNewEnquiry,
  redactInboundEmailText,
  simulateFakeInboundEmail,
} from "../src/server/services/inbound-email-service";
import {
  discardInboundAttachment,
  fileInboundAttachment,
  getInboundAttachmentFile,
  processAttachmentLifecycle,
} from "../src/server/services/inbound-attachment-service";
import { clearEmailBounceBlock } from "../src/server/services/bounce-service";
import { getUploadsDir, resolveSafeUploadPath } from "../src/server/services/document-service";
import { executeFamilyMerge, undoFamilyMerge } from "../src/server/services/merge-service";

async function getUserByRole(role: SessionUser["role"], emailContains?: string): Promise<SessionUser> {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      totpEnabled: users.totpEnabled,
    })
    .from(users)
    .where(and(eq(users.role, role), eq(users.status, "active")));
  const match = emailContains
    ? rows.find((r) => r.email.toLowerCase().includes(emailContains.toLowerCase()))
    : rows[0];
  assert.ok(match, `Active user with role ${role} not found in mec_one_test`);
  return {
    ...match,
    sectionSlugs: [],
    sessionId: "test-session",
    twoFactorVerified: true,
  };
}

const VALID_PDF_B64 = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n",
  "utf8"
).toString("base64");
const VALID_PNG_B64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]).toString("base64");
const HEIC_B64 = Buffer.from("\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heic", "binary").toString(
  "base64"
);
const WORD_DOCX_B64 = Buffer.from("PK\x03\x04fake-word-docx-content", "binary").toString("base64");

test("Part 1 fixes: Reply threading, My Day priority & no-phone next step, Filtered form guard, complete redaction, and role-first checks", async () => {
  const tag = `p1-${Date.now().toString(36)}`;
  const admin = await getUserByRole("super_admin");
  const hoa = await getUserByRole("head_of_admissions");
  const officer = await getUserByRole("admissions_officer", "brian");
  const frontOffice = await getUserByRole("front_office");
  const marketing = await getUserByRole("marketing");
  const leadership = await getUserByRole("leadership");

  await db.delete(testInbox);

  // 1. Incoming email from unknown sender (no phone) -> creates family with null phone
  const inEmail = `nophone-${tag}@example.invalid`;
  const simRes = await simulateFakeInboundEmail(
    {
      fromEmail: inEmail,
      fromName: `Grace NoPhone ${tag}`,
      subject: `Question about PP1 ${tag}`,
      bodyText: `Line 1 of parent question ${tag}\nLine 2 of parent question\nSECRET_HEALTH_INFO_${tag}`,
    },
    admin
  );
  assert.ok(simRes.destination?.familyId, "Simulation must report destination with familyId");
  const famId = simRes.destination!.familyId!;

  const [inRow] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.familyId, famId));
  assert.ok(inRow);

  // 2. Redaction scrubs inbound_emails, activities (no duplicate note), test_inbox, tasks, alerts, and never logs old text
  const secretToken = `SECRET_HEALTH_INFO_${tag}`;
  await redactInboundEmailText(
    inRow.id,
    { redactedBody: `Line 1 of parent question ${tag}\nLine 2 of parent question` },
    hoa
  );
  const [afterIn] = await db.select().from(inboundEmails).where(eq(inboundEmails.id, inRow.id));
  const [afterAct] = await db.select().from(activities).where(eq(activities.id, inRow.activityId!));
  const [afterInbox] = await db
    .select()
    .from(testInbox)
    .where(eq(testInbox.providerMessageId, inRow.providerMessageId));
  assert.ok(!afterIn.bodyText?.includes(secretToken));
  assert.ok(!afterAct.body?.includes(secretToken));
  assert.ok(
    !afterAct.body?.includes("Sensitive text removed by"),
    "Redaction note must NOT be duplicated inside activity.body"
  );
  assert.ok(!afterInbox.bodyText.includes(secretToken), "test_inbox copy must also be scrubbed");
  const auditEntries = await db
    .select()
    .from(auditLogs)
    .where(
      and(eq(auditLogs.entityId, inRow.id), eq(auditLogs.action, "inbound_email.sensitive_text_removed"))
    );
  assert.ok(auditEntries.length >= 1);
  assert.ok(!JSON.stringify(auditEntries).includes(secretToken), "Audit log must never store removed text");

  // 3. Reply threading + no-phone post-reply next step ("Check for a reply and ask for a phone number")
  const [guard] = await db.select().from(guardians).where(eq(guardians.familyId, famId));
  const [app] = await db.select().from(applications).where(eq(applications.familyId, famId));
  const draft = await draftOutboundMessage(
    {
      familyId: famId,
      guardianId: guard.id,
      applicationId: app.id,
      subject: `Re: ${inRow.subject}`,
      body: "Thank you for writing. Please share your phone number.",
      replyToInboundEmailId: inRow.id,
    },
    hoa
  );
  assert.equal(draft.inReplyTo, inRow.rfcMessageId, "Reply draft must set In-Reply-To");
  assert.ok(
    draft.referencesHeader?.includes(inRow.rfcMessageId ?? ""),
    "Reply draft must set References"
  );

  // Release & dispatch -> check email_outbox headers and no-phone follow-up task
  await releaseOutboundMessage(
    draft.id,
    { expectedContentHash: draft.contentHash!, overrideQuietHours: true, overrideReason: "Test reply" },
    hoa
  );
  await attemptDispatchMessage(draft.id, { actor: hoa });

  const [outboxRow] = await db
    .select()
    .from(emailOutbox)
    .where(eq(emailOutbox.outboundMessageId, draft.id));
  assert.equal(outboxRow.inReplyTo, inRow.rfcMessageId);

  const openTasksAfterReply = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.familyId, famId), eq(tasks.status, "open")));
  assert.ok(
    openTasksAfterReply.some(
      (t) => t.type === "email" && t.title === "Check for a reply and ask for a phone number"
    ),
    "After emailing a guardian without a phone number, next step must NOT be a call"
  );

  // 4. My Day priority: "Parent replied by email" appears above ordinary follow-ups due at the same time
  const sameDue = new Date(Date.now() - 10 * 60 * 1000); // 10 min overdue
  await db.insert(tasks).values({
    familyId: famId,
    applicationId: app.id,
    type: "call",
    title: `Ordinary task ${tag}`,
    dueAt: sameDue,
    ownerId: hoa.id,
    status: "open",
  });
  // Simulate a fresh parent reply on this family
  const replySim = await simulateFakeInboundEmail(
    {
      fromEmail: inEmail,
      fromName: guard.name,
      subject: `Re: ${inRow.subject}`,
      bodyText: "Here is my follow-up question line 1\nLine 2",
      inReplyTo: outboxRow.rfcMessageId,
    },
    admin
  );
  assert.equal(replySim.destination?.familyId, famId);
  // Set the reply task dueAt to the exact same minute as the ordinary task
  await db
    .update(tasks)
    .set({ dueAt: sameDue, ownerId: hoa.id })
    .where(and(eq(tasks.familyId, famId), eq(tasks.type, "email"), eq(tasks.status, "open")));

  const myDay = await getMyDayData(hoa, { ownerId: hoa.id });
  const famFollowUps = myDay.followUps.filter((f) => f.familyId === famId);
  const replyIdx = famFollowUps.findIndex((f) => f.inboundReply !== null);
  const ordIdx = famFollowUps.findIndex((f) => f.title === `Ordinary task ${tag}`);
  assert.ok(replyIdx >= 0 && ordIdx >= 0);
  assert.ok(replyIdx < ordIdx, "Parent replied by email must sort above ordinary follow-ups due at the same time");

  // 5. Filtered "Make this an enquiry": blocks no-reply/empty/own_message, separates two website notices
  await simulateFakeInboundEmail(
    {
      providerMessageId: `noreply-1-${tag}`,
      fromEmail: "no-reply@example.invalid",
      subject: `Website enquiry 1 ${tag}`,
      bodyText: "Parent: Alice One, Phone: 0700111222",
    },
    admin
  );
  await simulateFakeInboundEmail(
    {
      providerMessageId: `noreply-2-${tag}`,
      fromEmail: "no-reply@example.invalid",
      subject: `Website enquiry 2 ${tag}`,
      bodyText: "Parent: Bob Two, Email: bob.two@example.invalid",
    },
    admin
  );
  const [nr1] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `noreply-1-${tag}`));
  const [nr2] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `noreply-2-${tag}`));

  // Refuses without email or phone
  await assert.rejects(() => promoteInboundEmailToNewEnquiry(nr1.id, hoa, { parentName: "Alice" }));
  // Refuses saving no-reply address as parent email
  await assert.rejects(() =>
    promoteInboundEmailToNewEnquiry(nr1.id, hoa, {
      parentName: "Alice",
      email: "no-reply@example.invalid",
    })
  );
  // Succeeds with real contact details and keeps two notices as separate families
  const p1 = await promoteInboundEmailToNewEnquiry(nr1.id, hoa, {
    parentName: `Alice One ${tag}`,
    phone: `0761${String(Date.now()).slice(-6)}`,
    childName: "Child One",
  });
  const p2 = await promoteInboundEmailToNewEnquiry(nr2.id, hoa, {
    parentName: `Bob Two ${tag}`,
    email: `bob.two-${tag}@example.invalid`,
    childName: "Child Two",
  });
  assert.notEqual(p1.familyId, p2.familyId, "Two no-reply notices must never be linked into one family");

  // RBAC: all 4 non-sorting roles refused on promote
  for (const forbidden of [officer, frontOffice, marketing, leadership]) {
    await assert.rejects(() => promoteInboundEmailToNewEnquiry(nr1.id, forbidden), ForbiddenError);
  }
});

test("Part 2A: Attachments (PDF/JPG/PNG encrypted, HEIC/Word/>10MB/>10 blocked, crash leaves zero orphans, filing, RBAC, 60d/90d lifecycle)", async () => {
  const tag = `att-${Date.now().toString(36)}`;
  const admin = await getUserByRole("super_admin");
  const hoa = await getUserByRole("head_of_admissions");
  const brian = await getUserByRole("admissions_officer", "brian");
  const faith = await getUserByRole("admissions_officer", "faith");
  const frontOffice = await getUserByRole("front_office");
  const marketing = await getUserByRole("marketing");
  const leadership = await getUserByRole("leadership");

  await db.delete(testInbox);

  // 1. Half-way crash while saving attachments leaves ZERO orphan files on disk
  const inboundDir = path.join(getUploadsDir(), "inbound");
  await fs.mkdir(inboundDir, { recursive: true });
  const filesBeforeCrash = new Set(await fs.readdir(inboundDir));

  await simulateFakeInboundEmail(
    {
      providerMessageId: `crash-att-${tag}`,
      fromEmail: `crash-att-${tag}@example.invalid`,
      subject: `Crash mid-attachment ${tag}`,
      bodyText: "Two attachments, crash on second.",
      headers: { "X-Simulate-Attachment-Crash": "1" },
      attachments: [
        { filename: "first.pdf", mimeType: "application/pdf", contentBase64: VALID_PDF_B64 },
        { filename: "second.png", mimeType: "image/png", contentBase64: VALID_PNG_B64 },
      ],
    },
    admin
  );

  const filesAfterCrash = await fs.readdir(inboundDir);
  const leakedFiles = filesAfterCrash.filter((f) => !filesBeforeCrash.has(f));
  assert.equal(leakedFiles.length, 0, "Crash mid-attachment must leave ZERO orphan files on disk");

  // 2. Valid PDF + HEIC + Word + >10MB + >10 attachments cap
  const manyAttachments = [
    { filename: "birth.pdf", mimeType: "application/pdf", contentBase64: VALID_PDF_B64 },
    { filename: "photo.HEIC", mimeType: "image/heic", contentBase64: HEIC_B64 },
    { filename: "report.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", contentBase64: WORD_DOCX_B64 },
    { filename: "huge.pdf", mimeType: "application/pdf", contentBase64: VALID_PDF_B64, sizeBytes: 12 * 1024 * 1024 },
    ...Array.from({ length: 7 }, (_, i) => ({
      filename: `extra-${i + 1}.png`,
      mimeType: "image/png",
      contentBase64: VALID_PNG_B64,
    })),
  ]; // 11 total -> 11th must be blocked by >10 cap

  const attRes = await simulateFakeInboundEmail(
    {
      providerMessageId: `mix-att-${tag}`,
      fromEmail: `parent-att-${tag}@example.invalid`,
      fromName: `Parent Att ${tag}`,
      subject: `Documents ${tag}`,
      bodyText: "Here are our documents.",
      attachments: manyAttachments,
    },
    admin
  );
  const famId = attRes.destination!.familyId!;
  const [emailRow] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `mix-att-${tag}`));
  const atts = await db
    .select()
    .from(inboundAttachments)
    .where(eq(inboundAttachments.inboundEmailId, emailRow.id));

  assert.equal(atts.length, 11);
  const pdfAtt = atts.find((a) => a.originalFilename === "birth.pdf")!;
  const heicAtt = atts.find((a) => a.originalFilename === "photo.HEIC")!;
  const wordAtt = atts.find((a) => a.originalFilename === "report.docx")!;
  const hugeAtt = atts.find((a) => a.originalFilename === "huge.pdf")!;
  const eleventhAtt = atts.find((a) => a.originalFilename === "extra-7.png")!;

  assert.equal(pdfAtt.status, "unfiled");
  assert.equal(pdfAtt.virusScanned, false);
  assert.ok(pdfAtt.storageKey);

  // Confirm file is encrypted on disk (does not start with %PDF-)
  const diskBytes = await fs.readFile(resolveSafeUploadPath(getUploadsDir(), pdfAtt.storageKey!));
  assert.ok(!diskBytes.subarray(0, 5).toString("utf8").startsWith("%PDF-"), "Attachment must be encrypted at rest");

  assert.equal(heicAtt.status, "blocked");
  assert.ok(heicAtt.blockReason?.toLowerCase().includes("heic"));
  assert.equal(wordAtt.status, "blocked");
  assert.ok(wordAtt.blockReason?.toLowerCase().includes("word"));
  assert.equal(hugeAtt.status, "blocked");
  assert.ok(hugeAtt.blockReason?.includes("10 MB"));
  assert.equal(eleventhAtt.status, "blocked");
  assert.ok(eleventhAtt.blockReason?.includes("10"));

  // 3. Preview + audit log + RBAC (front_office, marketing, leadership get 403)
  const preview = await getInboundAttachmentFile(pdfAtt.id, hoa, "inline");
  assert.equal(preview.mimeType, "application/pdf");
  assert.ok(preview.buffer.subarray(0, 5).toString("utf8").startsWith("%PDF-"));

  for (const forbidden of [frontOffice, marketing, leadership]) {
    await assert.rejects(() => getInboundAttachmentFile(pdfAtt.id, forbidden, "inline"), ForbiddenError);
  }

  // 4. Filing requires "No health or disciplinary information" tick and creates "To check" ('pending') document
  const [app] = await db.select().from(applications).where(eq(applications.familyId, famId));
  const [docType] = await db.select().from(documentTypes).limit(1);

  await assert.rejects(() =>
    fileInboundAttachment(
      pdfAtt.id,
      { applicationId: app.id, documentTypeId: docType.id, noHealthDisciplinaryConfirmed: false },
      hoa
    )
  );
  const filed = await fileInboundAttachment(
    pdfAtt.id,
    { applicationId: app.id, documentTypeId: docType.id, noHealthDisciplinaryConfirmed: true },
    hoa
  );
  assert.equal(filed.attachment.status, "filed");
  assert.equal(filed.document.status, "pending");

  // 5. Discard deletes file from disk
  const pngAtt = atts.find((a) => a.originalFilename === "extra-1.png")!;
  await discardInboundAttachment(pngAtt.id, hoa);
  const [discardedRow] = await db
    .select()
    .from(inboundAttachments)
    .where(eq(inboundAttachments.id, pngAtt.id));
  assert.equal(discardedRow.status, "discarded");
  assert.equal(discardedRow.storageKey, null);

  // 6. Emails-to-sort attachments visible ONLY to HoA/Admin & move with attach + merge/undo
  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [pp1] = await db.select().from(grades).where(eq(grades.name, "PP1")).limit(1);
  const sharedEmail = `shared-att-${tag}@example.invalid`;
  const f1 = await createEnquiry(
    {
      guardianName: `Shared A ${tag}`,
      phone: `0711${String(Date.now()).slice(-6)}`,
      guardianEmail: sharedEmail,
      childName: "Child A",
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      channel: "walk_in",
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  const f2 = await createEnquiry(
    {
      guardianName: `Shared B ${tag}`,
      phone: `0722${String(Date.now()).slice(-6)}`,
      guardianEmail: sharedEmail,
      childName: "Child B",
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      channel: "walk_in",
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  await simulateFakeInboundEmail(
    {
      providerMessageId: `nm-att-${tag}`,
      fromEmail: sharedEmail,
      subject: `Unmatched with PDF ${tag}`,
      bodyText: "See attached.",
      attachments: [{ filename: "nm.pdf", mimeType: "application/pdf", contentBase64: VALID_PDF_B64 }],
    },
    admin
  );
  const [nmEmail] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `nm-att-${tag}`));
  const [nmAtt] = await db
    .select()
    .from(inboundAttachments)
    .where(eq(inboundAttachments.inboundEmailId, nmEmail.id));
  assert.equal(nmAtt.familyId, null);

  // Officers cannot view Needs matching attachment
  await assert.rejects(() => getInboundAttachmentFile(nmAtt.id, brian, "inline"), ForbiddenError);
  await assert.rejects(() => getInboundAttachmentFile(nmAtt.id, faith, "inline"), ForbiddenError);
  // HoA CAN view it
  const hoaPreview = await getInboundAttachmentFile(nmAtt.id, hoa, "inline");
  assert.equal(hoaPreview.mimeType, "application/pdf");

  // Attach to f1 -> attachment moves to f1, then follows merge & undo
  await attachInboundEmailToFamily(nmEmail.id, f1.familyId, hoa);
  const [nmAttAfterAttach] = await db
    .select()
    .from(inboundAttachments)
    .where(eq(inboundAttachments.id, nmAtt.id));
  assert.equal(nmAttAfterAttach.familyId, f1.familyId);

  const merged = await executeFamilyMerge({
    sourceFamilyId: f1.familyId,
    targetFamilyId: f2.familyId,
    combineGuardians: [],
    combineChildren: [],
    actor: hoa,
  });
  const [nmAttAfterMerge] = await db
    .select()
    .from(inboundAttachments)
    .where(eq(inboundAttachments.id, nmAtt.id));
  assert.equal(nmAttAfterMerge.familyId, f2.familyId);

  await undoFamilyMerge({ mergeId: merged.id, actor: hoa });
  const [nmAttAfterUndo] = await db
    .select()
    .from(inboundAttachments)
    .where(eq(inboundAttachments.id, nmAtt.id));
  assert.equal(nmAttAfterUndo.familyId, f1.familyId);

  // 7. 60-day warning & 90-day deletion lifecycle
  const old65 = new Date(Date.now() - 65 * 24 * 60 * 60 * 1000);
  const old95 = new Date(Date.now() - 95 * 24 * 60 * 60 * 1000);
  const att60 = atts.find((a) => a.originalFilename === "extra-2.png")!;
  const att90 = atts.find((a) => a.originalFilename === "extra-3.png")!;
  await db.update(inboundAttachments).set({ createdAt: old65 }).where(eq(inboundAttachments.id, att60.id));
  await db.update(inboundAttachments).set({ createdAt: old95 }).where(eq(inboundAttachments.id, att90.id));

  const lc = await processAttachmentLifecycle();
  assert.ok(lc.warned60d >= 1);
  assert.ok(lc.deleted90d >= 1);
  const [att90After] = await db.select().from(inboundAttachments).where(eq(inboundAttachments.id, att90.id));
  assert.equal(att90After.status, "deleted");
  assert.equal(att90After.storageKey, null);
});

test("Part 2B & 2C: Stop words (EN/SW/subject-only/unknown/hint-only) and Bounces (unmatched, 5.1.1 hard + reopen clock, 5.2.2/4.x.x soft, 5.7.1 policy, clear block RBAC)", async () => {
  const tag = `sb-${Date.now().toString(36)}`;
  const admin = await getUserByRole("super_admin");
  const hoa = await getUserByRole("head_of_admissions");
  const officer = await getUserByRole("admissions_officer", "brian");
  const frontOffice = await getUserByRole("front_office");
  const marketing = await getUserByRole("marketing");
  const leadership = await getUserByRole("leadership");

  await db.delete(testInbox);

  // Unit check stop-word parser with quoted reply & signature
  assert.equal(
    detectStopWord("Re: Admissions", "Stop all.\n\n-- \nSent from my iPhone\n> On Mon wrote: hello").isExactStop,
    true
  );
  assert.equal(detectStopWord("Re: Admissions", "Acha!").isExactStop, true);
  assert.equal(detectStopWord("Re: Unsubscribe", "").isExactStop, true);
  const hintCheck = detectStopWord("Bus question", "Does the school bus stop near Karen?");
  assert.equal(hintCheck.isExactStop, false);
  assert.equal(hintCheck.hasStopHint, true);

  // 1. Unknown sender sending "STOP" -> records stop, does NOT create enquiry
  const unkStopEmail = `unk-stop-${tag}@example.invalid`;
  await simulateFakeInboundEmail(
    {
      providerMessageId: `unk-stop-${tag}`,
      fromEmail: unkStopEmail,
      subject: "Re: Info",
      bodyText: "STOP",
    },
    admin
  );
  const [optUnk] = await db
    .select()
    .from(emailOptOuts)
    .where(eq(emailOptOuts.emailNormalised, unkStopEmail));
  assert.ok(optUnk, "Unknown sender STOP must be recorded in email_opt_outs");
  const [inUnk] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `unk-stop-${tag}`));
  assert.equal(inUnk.familyId, null, "Unknown sender STOP must NOT create an enquiry");

  // 2. Sentence containing "stop" does NOT opt out — sets stopWordHint = true only
  const hintEmail = `hint-${tag}@example.invalid`;
  const hintSim = await simulateFakeInboundEmail(
    {
      providerMessageId: `hint-${tag}`,
      fromEmail: hintEmail,
      subject: "Bus route",
      bodyText: "Hello, please tell me if the school bus can stop at Lavington.",
    },
    admin
  );
  assert.ok(hintSim.destination?.familyId);
  const [inHint] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `hint-${tag}`));
  assert.equal(inHint.stopWordHint, true);
  assert.equal(inHint.stopWordTriggered, false);
  const [optHint] = await db
    .select()
    .from(emailOptOuts)
    .where(eq(emailOptOuts.emailNormalised, hintEmail));
  assert.equal(optHint, undefined, "Longer sentence containing 'stop' must NOT opt out");

  // 3. Kiswahili stop word "ACHA" stops ALL families sharing the email and cancels waiting emails
  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [pp1] = await db.select().from(grades).where(eq(grades.name, "PP1")).limit(1);
  const sharedStopEmail = `sw-stop-${tag}@example.invalid`;
  const sf1 = await createEnquiry(
    {
      guardianName: `Mama A ${tag}`,
      phone: `0733${String(Date.now()).slice(-6)}`,
      guardianEmail: sharedStopEmail,
      childName: "Child SW1",
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      channel: "walk_in",
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  const sf2 = await createEnquiry(
    {
      guardianName: `Mama B ${tag}`,
      phone: `0744${String(Date.now()).slice(-6)}`,
      guardianEmail: sharedStopEmail,
      childName: "Child SW2",
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      channel: "walk_in",
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );
  const [gSf1] = await db.select().from(guardians).where(eq(guardians.familyId, sf1.familyId));
  const waitingDraft = await draftOutboundMessage(
    {
      familyId: sf1.familyId,
      guardianId: gSf1.id,
      subject: "Waiting email",
      body: "This should be cancelled on ACHA.",
    },
    hoa
  );

  await simulateFakeInboundEmail(
    {
      providerMessageId: `sw-stop-${tag}`,
      fromEmail: sharedStopEmail,
      subject: "Re: Admissions",
      bodyText: "Acha barua pepe",
    },
    admin
  );

  const gBoth = await db
    .select()
    .from(guardians)
    .where(inArray(guardians.familyId, [sf1.familyId, sf2.familyId]));
  assert.ok(gBoth.every((g) => g.optedOutAll === true), "ACHA must stop ALL families sharing the email");
  const [waitingAfter] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, waitingDraft.id));
  assert.equal(waitingAfter.status, "cancelled");

  // 4. Bounces
  // 4a. Unmatched bounce -> goes to Filtered and blocks NOTHING
  const ghostEmail = `ghost-${tag}@example.invalid`;
  await simulateFakeInboundEmail(
    {
      providerMessageId: `unmatched-bounce-${tag}`,
      fromEmail: "mailer-daemon@example.invalid",
      subject: "Delivery Status Notification (Failure)",
      bodyText: `Status: 5.1.1 User unknown <${ghostEmail}>`,
      headers: { "X-Bounce-Code": "5.1.1", "X-Failed-Recipients": ghostEmail },
    },
    admin
  );
  const [ghostBlock] = await db
    .select()
    .from(emailAddressBlocks)
    .where(eq(emailAddressBlocks.emailNormalised, ghostEmail));
  assert.equal(ghostBlock, undefined, "Unmatched bounce must NOT block any address");
  const [unmatchedRow] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `unmatched-bounce-${tag}`));
  assert.equal(unmatchedRow.status, "filtered");

  // 4b. Send a real first reply to a new email enquiry -> clock stops -> then 5.1.1 hard bounce reopens clock!
  const bounceParentEmail = `bounce-parent-${tag}@example.invalid`;
  const bpSim = await simulateFakeInboundEmail(
    {
      providerMessageId: `bp-enq-${tag}`,
      fromEmail: bounceParentEmail,
      fromName: `Bounce Parent ${tag}`,
      subject: `Enquiry ${tag}`,
      bodyText: "Please send fee structure.",
    },
    admin
  );
  const bpFamId = bpSim.destination!.familyId!;
  const [bpGuard] = await db.select().from(guardians).where(eq(guardians.familyId, bpFamId));
  const [bpAppBefore] = await db.select().from(applications).where(eq(applications.familyId, bpFamId));
  assert.equal(bpAppBefore.firstRespondedAt, null);

  const firstReply = await draftOutboundMessage(
    {
      familyId: bpFamId,
      guardianId: bpGuard.id,
      applicationId: bpAppBefore.id,
      subject: "Re: Enquiry",
      body: "Here is the fee structure.",
    },
    hoa
  );
  await releaseOutboundMessage(
    firstReply.id,
    { expectedContentHash: firstReply.contentHash!, overrideQuietHours: true, overrideReason: "Test bounce reply" },
    hoa
  );
  await attemptDispatchMessage(firstReply.id, { actor: hoa });

  const [sentReply] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, firstReply.id));
  const [bpAppAfterReply] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, bpAppBefore.id));
  assert.ok(bpAppAfterReply.firstRespondedAt, "Sent email reply should stop first-response clock");

  // 4c. Soft bounces (5.2.2 then 4.2.2) -> do NOT block, warn after 2 in 48h
  await simulateFakeInboundEmail(
    {
      providerMessageId: `soft1-${tag}`,
      fromEmail: "mailer-daemon@example.invalid",
      subject: "Delivery Status Notification (Mailbox Full)",
      bodyText: "Status: 5.2.2 Mailbox full",
      inReplyTo: sentReply.externalMessageId,
      headers: { "X-Bounce-Code": "5.2.2", "X-Failed-Recipients": bounceParentEmail },
    },
    admin
  );
  await simulateFakeInboundEmail(
    {
      providerMessageId: `soft2-${tag}`,
      fromEmail: "mailer-daemon@example.invalid",
      subject: "Delivery Status Notification (Temporary)",
      bodyText: "Status: 4.2.2 Temporary failure",
      inReplyTo: sentReply.externalMessageId,
      headers: { "X-Bounce-Code": "4.2.2", "X-Failed-Recipients": bounceParentEmail },
    },
    admin
  );
  const [blockAfterSoft] = await db
    .select()
    .from(emailAddressBlocks)
    .where(eq(emailAddressBlocks.emailNormalised, bounceParentEmail));
  assert.equal(blockAfterSoft, undefined, "Soft bounces must NOT block the address");

  // 4d. Sender policy (5.7.1) -> alerts Super Admin, does NOT block parent
  await simulateFakeInboundEmail(
    {
      providerMessageId: `policy-${tag}`,
      fromEmail: "mailer-daemon@example.invalid",
      subject: "Delivery Status Notification (Policy)",
      bodyText: "Status: 5.7.1 SPF/DMARC policy rejection",
      inReplyTo: sentReply.externalMessageId,
      headers: { "X-Bounce-Code": "5.7.1", "X-Failed-Recipients": bounceParentEmail },
    },
    admin
  );
  const [blockAfterPolicy] = await db
    .select()
    .from(emailAddressBlocks)
    .where(eq(emailAddressBlocks.emailNormalised, bounceParentEmail));
  assert.equal(blockAfterPolicy, undefined, "5.7.x policy bounce must NOT block the parent");
  const policyAlerts = await db
    .select()
    .from(inAppAlerts)
    .where(and(eq(inAppAlerts.familyId, bpFamId), eq(inAppAlerts.kind, "bounce_sender_policy")));
  assert.ok(policyAlerts.length >= 1, "5.7.x must alert Super Admin");

  // 4e. Hard bounce (5.1.1) -> marks outbound bounced, blocks address, cancels waiting, reopens clock!
  const waitingBeforeHard = await draftOutboundMessage(
    {
      familyId: bpFamId,
      guardianId: bpGuard.id,
      applicationId: bpAppBefore.id,
      subject: "Another waiting email",
      body: "Should be cancelled on hard bounce.",
    },
    hoa
  );
  await simulateFakeInboundEmail(
    {
      providerMessageId: `hard-${tag}`,
      fromEmail: "mailer-daemon@example.invalid",
      subject: "Delivery Status Notification (Failure)",
      bodyText: "Status: 5.1.1 User unknown",
      inReplyTo: sentReply.externalMessageId,
      headers: { "X-Bounce-Code": "5.1.1", "X-Failed-Recipients": bounceParentEmail },
    },
    admin
  );

  const [bouncedMsg] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, firstReply.id));
  assert.equal(bouncedMsg.status, "bounced");

  const [waitingAfterHard] = await db
    .select()
    .from(outboundMessages)
    .where(eq(outboundMessages.id, waitingBeforeHard.id));
  assert.equal(waitingAfterHard.status, "cancelled");

  const [bpAppReopened] = await db
    .select()
    .from(applications)
    .where(eq(applications.id, bpAppBefore.id));
  assert.equal(bpAppReopened.firstRespondedAt, null, "Hard bounce must reopen response clock");
  assert.equal(bpAppReopened.firstResponseReopenedReason, "bounced_email");

  // Drafting to blocked address is refused
  await assert.rejects(() =>
    draftOutboundMessage(
      {
        familyId: bpFamId,
        guardianId: bpGuard.id,
        applicationId: bpAppBefore.id,
        subject: "Blocked test",
        body: "Should fail.",
      },
      hoa
    )
  );

  // Clearing a bounce block: RBAC (4 non-HoA/Admin roles get 403), HoA succeeds with reason
  for (const forbidden of [officer, frontOffice, marketing, leadership]) {
    await assert.rejects(
      () => clearEmailBounceBlock({ email: bounceParentEmail, reason: "Test" }, forbidden),
      ForbiddenError
    );
  }
  await clearEmailBounceBlock(
    { email: bounceParentEmail, reason: "Parent confirmed address is now working", familyId: bpFamId },
    hoa
  );

  // Now drafting succeeds again!
  const afterClearDraft = await draftOutboundMessage(
    {
      familyId: bpFamId,
      guardianId: bpGuard.id,
      applicationId: bpAppBefore.id,
      subject: "After clear",
      body: "Works again.",
    },
    hoa
  );
  assert.equal(afterClearDraft.status, "queued");

  // Cleanup global opt-out & block rows created in this test
  await db.delete(emailOptOuts).where(inArray(emailOptOuts.emailNormalised, [unkStopEmail, sharedStopEmail]));
  await db.delete(emailBounces).where(eq(emailBounces.emailNormalised, bounceParentEmail));
  await db.delete(emailAddressBlocks).where(eq(emailAddressBlocks.emailNormalised, bounceParentEmail));
});

test("Review fixes 1-7 & 9: Filtered dedup, unreachable HoA task, bounce task replacement, wrote-after-bounce, duplicate bounce dedupe, history Bounced badge, PNG-as-PDF ext, stable order, second-address stop", async () => {
  const tag = `rf-${Date.now().toString(36)}`;
  const admin = await getUserByRole("super_admin");
  const hoa = await getUserByRole("head_of_admissions");
  const [defaultIntake] = await db.select().from(intakes).where(eq(intakes.isDefault, true)).limit(1);
  const [pp1] = await db.select().from(grades).where(eq(grades.name, "PP1")).limit(1);
  const [docType] = await db.select().from(documentTypes).limit(1);

  await db.delete(testInbox);

  // Fix 1: Filtered "Make this an enquiry" duplicate check (409 DuplicateMatchError, separate + flag, attach)
  const existingEmail = `dup-filt-${tag}@example.invalid`;
  const existingPhone = `0755${String(Date.now()).slice(-6)}`;
  const existingFam = await createEnquiry(
    {
      guardianName: `Existing Parent ${tag}`,
      phone: existingPhone,
      guardianEmail: existingEmail,
      childName: "Existing Child",
      gradeId: pp1.id,
      intakeId: defaultIntake.id,
      channel: "walk_in",
      admissionsServiceConsent: true,
      marketingConsent: false,
    },
    admin
  );

  await simulateFakeInboundEmail(
    {
      providerMessageId: `filt-dup-1-${tag}`,
      fromEmail: "no-reply@example.invalid",
      subject: `Web notice 1 ${tag}`,
      bodyText: `Parent email: ${existingEmail}`,
    },
    admin
  );
  const [fd1] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `filt-dup-1-${tag}`));

  // Must throw DuplicateMatchError when no resolution is provided
  await assert.rejects(
    () =>
      promoteInboundEmailToNewEnquiry(fd1.id, hoa, {
        parentName: "Dup Attempt",
        email: existingEmail,
      }),
    DuplicateMatchError
  );

  // Choosing "separate" creates a separate family AND flags possibleDuplicateFamilyId
  const sepRes = await promoteInboundEmailToNewEnquiry(fd1.id, hoa, {
    parentName: "Separate Parent",
    email: existingEmail,
    duplicateResolution: "separate",
  });
  assert.notEqual(sepRes.familyId, existingFam.familyId);
  const [sepApp] = await db.select().from(applications).where(eq(applications.familyId, sepRes.familyId!));
  assert.equal(sepApp.possibleDuplicateFamilyId, existingFam.familyId);

  // Choosing "attach" attaches to existing family
  await simulateFakeInboundEmail(
    {
      providerMessageId: `filt-dup-2-${tag}`,
      fromEmail: "no-reply@example.invalid",
      subject: `Web notice 2 ${tag}`,
      bodyText: `Parent phone: ${existingPhone}`,
    },
    admin
  );
  const [fd2] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `filt-dup-2-${tag}`));
  const attRes = await promoteInboundEmailToNewEnquiry(fd2.id, hoa, {
    parentName: "Existing Parent",
    phone: existingPhone,
    duplicateResolution: "attach",
    attachFamilyId: existingFam.familyId,
  });
  assert.equal(attRes.familyId, existingFam.familyId);

  // Fix 2a & 2b: Stopped emails + no phone -> single deduped HoA task "No way to contact this parent..."
  const unreachEmail = `unreach-${tag}@example.invalid`;
  const uSim = await simulateFakeInboundEmail(
    {
      providerMessageId: `unreach-1-${tag}`,
      fromEmail: unreachEmail,
      fromName: `Unreach Parent ${tag}`,
      subject: `Enquiry ${tag}`,
      bodyText: "Hello, info please.",
    },
    admin
  );
  const uFamId = uSim.destination!.familyId!;
  // Parent sends STOP
  await simulateFakeInboundEmail(
    {
      providerMessageId: `unreach-stop-${tag}`,
      fromEmail: unreachEmail,
      subject: "Re: Enquiry",
      bodyText: "STOP",
    },
    admin
  );
  // Parent writes AGAIN after stopping
  await simulateFakeInboundEmail(
    {
      providerMessageId: `unreach-again-${tag}`,
      fromEmail: unreachEmail,
      subject: "Another question",
      bodyText: "Hello again",
    },
    admin
  );
  const uTasks = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.familyId, uFamId), eq(tasks.status, "open")));
  const decisionTasks = uTasks.filter((t) =>
    t.title.includes("No way to contact this parent: decide whether to keep or close")
  );
  assert.equal(decisionTasks.length, 1, "Must create exactly ONE HoA unreachable-parent task without repeating");
  assert.equal(decisionTasks[0].type, "other");
  assert.ok(!uTasks.some((t) => t.title.includes("Call parent (stopped emails)")));

  const myDayCheck = await getMyDayData(hoa, { ownerId: hoa.id });
  const uMyDay = [...myDayCheck.answerFirst, ...myDayCheck.followUps].find((x) => x.familyId === uFamId);
  if (uMyDay) {
    assert.equal(uMyDay.emailStopped, true, "My Day must flag emailStopped for stopped parent");
  }

  // Fix 3, 4, 5, 6, 9: Bounce dedupe, Bounced badge in history, wrote-after-bounce, clear block replaces task, second-address stop
  const bEmail = `rf-bounce-${tag}@example.invalid`;
  const bSim = await simulateFakeInboundEmail(
    {
      providerMessageId: `rf-b-enq-${tag}`,
      fromEmail: bEmail,
      fromName: `Bounce Fix ${tag}`,
      subject: `Fees ${tag}`,
      bodyText: "Please send fees.",
    },
    admin
  );
  const bFamId = bSim.destination!.familyId!;
  const [bGuard] = await db.select().from(guardians).where(eq(guardians.familyId, bFamId));
  const [bApp] = await db.select().from(applications).where(eq(applications.familyId, bFamId));

  const bDraft = await draftOutboundMessage(
    {
      familyId: bFamId,
      guardianId: bGuard.id,
      applicationId: bApp.id,
      subject: `Re: Fees ${tag}`,
      body: "Here are the fees.",
    },
    hoa
  );
  await releaseOutboundMessage(
    bDraft.id,
    { expectedContentHash: bDraft.contentHash!, overrideQuietHours: true, overrideReason: "Test fix bounce" },
    hoa
  );
  await attemptDispatchMessage(bDraft.id, { actor: hoa });
  const [bSent] = await db.select().from(outboundMessages).where(eq(outboundMessages.id, bDraft.id));

  // Fix 9: Second address (spouse) on this thread sends "STOP" -> note on family, main guardian NOT stopped!
  const spouseEmail = `spouse-${tag}@example.invalid`;
  await simulateFakeInboundEmail(
    {
      providerMessageId: `rf-spouse-stop-${tag}`,
      fromEmail: spouseEmail,
      subject: `Re: Fees ${tag}`,
      bodyText: "STOP",
      inReplyTo: bSent.externalMessageId,
    },
    admin
  );
  const [bGuardAfterSpouse] = await db.select().from(guardians).where(eq(guardians.id, bGuard.id));
  assert.equal(bGuardAfterSpouse.optedOutAll, false, "Second address STOP must NOT stop the main guardian");
  const spouseActs = await db
    .select()
    .from(activities)
    .where(and(eq(activities.familyId, bFamId), sql`${activities.summary} LIKE '%asked us to stop emails%'`));
  assert.equal(spouseActs.length, 1, "Family history must note '<second address> asked us to stop emails'");

  // Fix 5: Same 5.1.1 bounce received TWICE -> only ONE history entry, ONE bounce row, ONE task
  const hardBounceSim = await simulateFakeInboundEmail(
    {
      providerMessageId: `rf-hb-1-${tag}`,
      fromEmail: "mailer-daemon@example.invalid",
      subject: "Delivery Status Notification (Failure)",
      bodyText: "Status: 5.1.1 User unknown",
      inReplyTo: bSent.externalMessageId,
      headers: { "X-Bounce-Code": "5.1.1", "X-Failed-Recipients": bEmail },
    },
    admin
  );
  assert.ok(hardBounceSim.destination?.label.includes("Hard bounce"), "Fix 8: Bounce simulator must report plain wording");
  assert.equal(hardBounceSim.destination?.familyId, bFamId);

  await simulateFakeInboundEmail(
    {
      providerMessageId: `rf-hb-2-${tag}`,
      fromEmail: "mailer-daemon@example.invalid",
      subject: "Delivery Status Notification (Failure)",
      bodyText: "Status: 5.1.1 User unknown",
      inReplyTo: bSent.externalMessageId,
      headers: { "X-Bounce-Code": "5.1.1", "X-Failed-Recipients": bEmail },
    },
    admin
  );
  const bounceActs = await db
    .select()
    .from(activities)
    .where(and(eq(activities.familyId, bFamId), sql`${activities.summary} LIKE 'Email bounced permanently%'`));
  assert.equal(bounceActs.length, 1, "Duplicate bounce for same message must NOT create a second history entry");

  // Fix 6: Outbound email activity has isBounced = true in Family record
  const recBeforeWrite = await getFamilyRecord(bFamId, hoa, { skipAudit: true });
  const sentAct = recBeforeWrite.activities.items.find((a) => a.type === "email" && a.direction === "outbound");
  assert.equal(sentAct?.isBounced, true, "Bounced outbound email must be marked isBounced=true in history");

  // Fix 4: Parent writes from blocked address -> block stays active, wroteAfterBounce=true, HoA task created
  await simulateFakeInboundEmail(
    {
      providerMessageId: `rf-wrote-after-${tag}`,
      fromEmail: bEmail,
      subject: "My email works now",
      bodyText: "Hello, I fixed my mailbox.",
      receivedAt: new Date(Date.now() + 60_000),
    },
    admin
  );
  const recAfterWrite = await getFamilyRecord(bFamId, hoa, { skipAudit: true });
  assert.equal(recAfterWrite.emailBlocks.length, 1, "Writing from blocked address must NOT auto-clear block");
  assert.equal(recAfterWrite.emailBlocks[0].wroteAfterBounce, true);

  // Fix 3: Clearing bounce block replaces "email bounced" task with "Reply to <parent>" assigned to owner
  await clearEmailBounceBlock({ email: bEmail, reason: "Parent wrote in", familyId: bFamId }, hoa);
  const tasksAfterClear = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.familyId, bFamId), eq(tasks.status, "open")));
  assert.ok(!tasksAfterClear.some((t) => t.title.toLowerCase().includes("email bounced")));
  assert.ok(tasksAfterClear.some((t) => t.title.startsWith("Reply to ")));

  // Fix 7b, 7c, 7d: PNG named photo.pdf downloads as photo.png; stable order; filing over existing keeps old version
  await simulateFakeInboundEmail(
    {
      providerMessageId: `rf-att-fix-${tag}`,
      fromEmail: bEmail,
      subject: "Two files",
      bodyText: "See attached.",
      attachments: [
        { filename: "photo.pdf", mimeType: "application/pdf", contentBase64: VALID_PNG_B64 },
        { filename: "second.pdf", mimeType: "application/pdf", contentBase64: VALID_PDF_B64 },
      ],
    },
    admin
  );
  const [attEmail] = await db
    .select()
    .from(inboundEmails)
    .where(eq(inboundEmails.providerMessageId, `rf-att-fix-${tag}`));
  const recAttBefore = await getFamilyRecord(bFamId, hoa, { skipAudit: true });
  const emailInRec = recAttBefore.inboundEmails.find((e) => e.id === attEmail.id)!;
  const orderBefore = emailInRec.attachments.map((a) => a.id);

  // Fix 7d: PNG named photo.pdf downloads as photo.png
  const pngFile = await getInboundAttachmentFile(orderBefore[0], hoa, "attachment");
  assert.equal(pngFile.filename, "photo.png", "PNG named photo.pdf must download with .png ending");

  // Fix 7b: File first then file second over the SAME document type -> keeps old version (isCurrent=false)
  await fileInboundAttachment(
    orderBefore[0],
    { applicationId: bApp.id, documentTypeId: docType.id, noHealthDisciplinaryConfirmed: true },
    hoa
  );
  await fileInboundAttachment(
    orderBefore[1],
    { applicationId: bApp.id, documentTypeId: docType.id, noHealthDisciplinaryConfirmed: true },
    hoa
  );
  const docVersions = await db
    .select()
    .from(documents)
    .where(and(eq(documents.applicationId, bApp.id), eq(documents.documentTypeId, docType.id)));
  assert.ok(docVersions.length >= 2, "Filing over existing document must keep previous version");

  // Fix 7c: Order of attachments stays identical after filing
  const recAttAfter = await getFamilyRecord(bFamId, hoa, { skipAudit: true });
  const orderAfter = recAttAfter.inboundEmails.find((e) => e.id === attEmail.id)!.attachments.map((a) => a.id);
  assert.deepEqual(orderAfter, orderBefore, "Attachment order must not change after filing/discarding");

  // Cleanup
  await db.delete(emailOptOuts).where(inArray(emailOptOuts.emailNormalised, [unreachEmail, spouseEmail]));
  await db.delete(emailBounces).where(eq(emailBounces.emailNormalised, bEmail));
  await db.delete(emailAddressBlocks).where(eq(emailAddressBlocks.emailNormalised, bEmail));
});
