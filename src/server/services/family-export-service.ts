import fs from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applicationForms,
  applications,
  assessmentResults,
  children,
  consents,
  dataRequests,
  documents,
  documentTypes,
  emailAddressBlocks,
  emailOptOuts,
  families,
  grades,
  guardians,
  handoverNotes,
  inboundAttachments,
  inboundEmails,
  intakes,
  lostReasons,
  outboundMessages,
  sections,
  sequenceEnrolments,
  socialItems,
  stageChanges,
  tasks,
  touches,
  visits,
} from "@/db/schema";
import { flagLabels } from "@/lib/family-flags";
import { type SocialKind, type SocialPlatform, socialSourceLabel } from "@/lib/social";
import { formatDateNairobi, formatDateTimeNairobi } from "@/lib/format";
import { decryptBuffer } from "@/server/crypto/file-crypto";
import type { SessionUser } from "@/server/auth/session";
import { describeFormForExport } from "./application-form-service";
import { logAudit } from "./audit-service";
import { assertExportAllowed, familyIdsWithMerged } from "./data-request-service";
import { getUploadsDir, resolveSafeUploadPath } from "./document-service";
import { STAGE_LABELS } from "./family-service";
import { unpackEncryptedBlob } from "./inbound-attachment-service";
import { getNairobiParts } from "./working-time";

export type FamilyExportFormat = "zip" | "pdf" | "json";

const EXTENSIONS: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
};

/** A stored file that goes into the ZIP, at `name`. */
interface ExportFile {
  name: string;
  read: () => Promise<Buffer>;
}

function fileNamer() {
  const used = new Set<string>();
  return (folder: string, label: string, mimeType: string | null) => {
    const safe = label.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "file";
    const ext = EXTENSIONS[mimeType ?? ""] ?? "";
    let name = `${folder}/${safe}${ext}`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${folder}/${safe}-${n}${ext}`;
    used.add(name.toLowerCase());
    return name;
  };
}

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

/**
 * Everything PREMIUM EDUCATIONAL INSTITUTION CRM holds about one family, including records merged into it (DPA-06).
 * Left out on purpose: staff names, internal ids, and which other family referred them.
 */
export async function collectFamilyData(familyId: string) {
  const familyIds = await familyIdsWithMerged(familyId);
  const [famRows, guardRows, childRows, appRows] = await Promise.all([
    db.select().from(families).where(inArray(families.id, familyIds)),
    db
      .select()
      .from(guardians)
      .where(inArray(guardians.familyId, familyIds))
      .orderBy(asc(guardians.createdAt)),
    db
      .select()
      .from(children)
      .where(inArray(children.familyId, familyIds))
      .orderBy(asc(children.createdAt)),
    db
      .select({
        app: applications,
        childName: children.name,
        section: sections.name,
        grade: grades.name,
        intake: intakes.name,
        lostReason: lostReasons.label,
      })
      .from(applications)
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(sections, eq(sections.id, applications.sectionId))
      .leftJoin(grades, eq(grades.id, applications.gradeId))
      .leftJoin(intakes, eq(intakes.id, applications.intakeId))
      .leftJoin(lostReasons, eq(lostReasons.id, applications.lostReasonId))
      .where(inArray(applications.familyId, familyIds))
      .orderBy(asc(applications.createdAt)),
  ]);
  const family = famRows.find((f) => f.id === familyId);
  if (!family) throw new Error("Family not found.");

  // drizzle turns an empty list into "false", so none of these need a special case
  const guardianIds = guardRows.map((g) => g.id);
  const appIds = appRows.map((a) => a.app.id);
  const emails = [
    ...new Set(guardRows.flatMap((g) => (g.email ? [g.email.trim().toLowerCase()] : []))),
  ];

  const [
    touchRows,
    stageRows,
    visitRows,
    assessmentRows,
    docRows,
    consentRows,
    activityRows,
    handoverRows,
    taskRows,
    sentRows,
    receivedRows,
    sequenceRows,
    optOutRows,
    blockRows,
    requestRows,
    referredRows,
    formRows,
    socialRows,
  ] = await Promise.all([
    db
      .select()
      .from(touches)
      .where(inArray(touches.applicationId, appIds))
      .orderBy(asc(touches.createdAt)),
    db
      .select()
      .from(stageChanges)
      .where(inArray(stageChanges.applicationId, appIds))
      .orderBy(asc(stageChanges.createdAt)),
    db
      .select()
      .from(visits)
      .where(inArray(visits.applicationId, appIds))
      .orderBy(asc(visits.startsAt)),
    db
      .select()
      .from(assessmentResults)
      .where(inArray(assessmentResults.applicationId, appIds))
      .orderBy(asc(assessmentResults.createdAt)),
    db
      .select({ doc: documents, type: documentTypes.name })
      .from(documents)
      .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
      .where(
        and(inArray(documents.applicationId, appIds), sql`${documents.storagePath} IS NOT NULL`)
      )
      .orderBy(asc(documentTypes.sortOrder), asc(documents.version)),
    db
      .select()
      .from(consents)
      .where(inArray(consents.guardianId, guardianIds))
      .orderBy(asc(consents.createdAt)),
    db
      .select()
      .from(activities)
      .where(inArray(activities.familyId, familyIds))
      .orderBy(asc(activities.createdAt)),
    db
      .select()
      .from(handoverNotes)
      .where(inArray(handoverNotes.familyId, familyIds))
      .orderBy(asc(handoverNotes.createdAt)),
    db
      .select()
      .from(tasks)
      .where(inArray(tasks.familyId, familyIds))
      .orderBy(asc(tasks.dueAt)),
    db
      .select()
      .from(outboundMessages)
      .where(
        or(
          inArray(outboundMessages.familyId, familyIds),
          inArray(outboundMessages.guardianId, guardianIds)
        )
      )
      .orderBy(asc(outboundMessages.createdAt)),
    db
      .select()
      .from(inboundEmails)
      .where(
        or(
          inArray(inboundEmails.familyId, familyIds),
          // Still waiting in Emails to sort, but sent from this family's address
          and(
            isNull(inboundEmails.familyId),
            inArray(sql`lower(${inboundEmails.fromEmail})`, emails)
          )
        )
      )
      .orderBy(asc(inboundEmails.receivedAt)),
    db
      .select({
        name: sequenceEnrolments.sequenceName,
        applicationId: sequenceEnrolments.applicationId,
        guardianId: sequenceEnrolments.guardianId,
        status: sequenceEnrolments.status,
        startedAt: sequenceEnrolments.startedAt,
        completedAt: sequenceEnrolments.completedAt,
        stoppedAt: sequenceEnrolments.stoppedAt,
        stopReason: sequenceEnrolments.stopReason,
      })
      .from(sequenceEnrolments)
      .where(inArray(sequenceEnrolments.applicationId, appIds))
      .orderBy(asc(sequenceEnrolments.startedAt)),
    db.select().from(emailOptOuts).where(inArray(emailOptOuts.emailNormalised, emails)),
    db.select().from(emailAddressBlocks).where(inArray(emailAddressBlocks.emailNormalised, emails)),
    db
      .select()
      .from(dataRequests)
      .where(inArray(dataRequests.familyId, familyIds))
      .orderBy(asc(dataRequests.receivedAt)),
    db
      .selectDistinct({
        guardianId: applications.referredByGuardianId,
        familyId: applications.familyId,
      })
      .from(applications)
      .where(
        and(
          inArray(applications.referredByGuardianId, guardianIds),
          eq(applications.isPartFinished, false)
        )
      ),
    db
      .select()
      .from(applicationForms)
      .where(inArray(applicationForms.applicationId, appIds))
      .orderBy(asc(applicationForms.createdAt)),
    db
      .select()
      .from(socialItems)
      .where(inArray(socialItems.familyId, familyIds))
      .orderBy(asc(socialItems.occurredAt)),
  ]);
  const attachmentRows = await db
    .select()
    .from(inboundAttachments)
    .where(inArray(inboundAttachments.inboundEmailId, receivedRows.map((e) => e.id)))
    .orderBy(asc(inboundAttachments.createdAt));

  const files: ExportFile[] = [];
  const nameFile = fileNamer();
  const stored = (storageKey: string) =>
    readFile(resolveSafeUploadPath(getUploadsDir(), storageKey));
  const guardianName = new Map(guardRows.map((g) => [g.id, g.name]));
  const referenceOf = new Map(appRows.map((a) => [a.app.id, a.app.reference]));
  const applicationRef = (id: string | null) => (id ? (referenceOf.get(id) ?? null) : null);

  const filesMissing: string[] = [];
  const religionHealthApplicationIds: string[] = [];
  const childOf = new Map(appRows.map((a) => [a.app.id, a.childName]));
  const forms = formRows.map((form) => {
    const { answers, religionAndHealth } = describeFormForExport(form);
    const child = childOf.get(form.applicationId) ?? null;
    if (!religionAndHealth) {
      filesMissing.push(`Religion and health answers on the application form for ${child}`);
    } else if (religionAndHealth.length > 0) {
      religionHealthApplicationIds.push(form.applicationId);
    }
    return {
      application: applicationRef(form.applicationId),
      child,
      status: form.status,
      startedAt: iso(form.startedAt),
      lastSavedAt: iso(form.lastSavedAt),
      sentAt: iso(form.submittedAt),
      declarationName: form.declarationName,
      answers,
      religionAndHealth: religionAndHealth ?? [],
    };
  });

  const data = {
    format: "mec-one-family-export",
    formatVersion: 1,
    school: "Moi Educational Centre",
    createdAt: new Date().toISOString(),
    family: {
      name: family.displayName,
      earlierRecordsJoined: famRows.filter((f) => f.id !== familyId).map((f) => f.displayName),
      estate: family.estate,
      addedAt: iso(family.createdAt),
      flags: flagLabels(family.flags),
      siblingDetail: family.flags.siblingDetail ?? null,
      alumniDetail: family.flags.alumniDetail ?? null,
      tags: family.tags,
    },
    guardians: guardRows.map((g) => ({
      name: g.name,
      relationship: g.relationship,
      phone: g.phonePrimary,
      otherPhone: g.phoneSecondary,
      email: g.email,
      estate: g.estate,
      preferredChannel: g.preferredChannel,
      preferredTime: g.preferredTimeNote,
      preferredLanguage: g.preferredLanguage === "sw" ? "Kiswahili" : "English",
      contactBasis: g.contactBasis,
      contactBasisAt: iso(g.contactBasisAt),
      askedForNoMessagesAt: g.optedOutAll ? iso(g.optedOutAt ?? g.updatedAt) : null,
      referralCode: g.referralCode,
      familiesReferred: new Set(
        referredRows.filter((r) => r.guardianId === g.id).map((r) => r.familyId)
      ).size,
      joinedWithRecordOf: g.mergedIntoGuardianId
        ? (guardianName.get(g.mergedIntoGuardianId) ?? null)
        : null,
      addedAt: iso(g.createdAt),
    })),
    children: childRows
      .filter((c) => !c.mergedIntoChildId)
      .map((c) => ({
        name: c.name,
        dateOfBirth: c.dateOfBirth,
        gender: c.gender,
        currentSchool: c.currentSchool,
        currentGrade: c.currentGrade,
        addedAt: iso(c.createdAt),
      })),
    applications: appRows.map(({ app, ...a }) => ({
      reference: app.reference,
      child: a.childName,
      section: a.section,
      grade: a.grade ?? (app.gradeNotSure ? "Not sure yet" : null),
      intake: a.intake ?? (app.intakeNotSure ? "Not sure yet" : null),
      stage: STAGE_LABELS[app.stage] ?? app.stage,
      enquiredAt: iso(app.createdAt),
      formNotFinished: app.isPartFinished,
      childAge: app.childAgeText,
      curriculum: app.curriculum,
      pathway: app.pathway,
      firstHeardThrough: app.firstSourceLabel,
      referralCodeTyped: app.referralCodeRaw,
      referredByAnotherParent: Boolean(app.referredByGuardianId),
      firstReplyAt: iso(app.firstRespondedAt),
      waitlistPosition: app.waitlistPosition,
      waitlistedAt: iso(app.waitlistedAt),
      offerIssuedAt: iso(app.offerIssuedAt),
      offerExpiresAt: iso(app.offerExpiresAt),
      offerLapsedAt: iso(app.offerLapsedAt),
      acceptedAt: iso(app.acceptedAt),
      acceptedHow: app.acceptanceMethod,
      acceptanceFeePaid: app.acceptanceFeePaid,
      admissionNumber: app.admissionNumber,
      closedAt: iso(app.closedAt),
      closedReason: a.lostReason,
      closedNote: app.lostReasonNote,
      contactPoints: touchRows
        .filter((t) => t.applicationId === app.id)
        .map((t) => ({
          at: iso(t.createdAt),
          through: t.sourceLabel,
          campaign: t.utmCampaign,
          campaignSource: t.utmSource,
          campaignMedium: t.utmMedium,
          campaignContent: t.utmContent,
          campaignTerm: t.utmTerm,
          adClickId: t.clickId,
          cameFrom: t.referrerUrl,
          landingPage: t.landingPage,
          pagesViewed: t.pagesViewed,
          qrCode: t.qrCode,
          eventCode: t.eventCode,
        })),
      stages: stageRows
        .filter((s) => s.applicationId === app.id)
        .map((s) => ({
          at: iso(s.createdAt),
          stage: STAGE_LABELS[s.toStage] ?? s.toStage,
          reason: s.reason,
        })),
      visits: visitRows
        .filter((v) => v.applicationId === app.id)
        .map((v) => ({
          type: v.type,
          startsAt: iso(v.startsAt),
          endsAt: iso(v.endsAt),
          status: v.status,
          notes: v.notes,
        })),
      assessments: assessmentRows
        .filter((r) => r.applicationId === app.id)
        .map((r) => ({
          at: iso(r.createdAt),
          recommendation: r.recommendation,
          scores: r.areas,
          summary: r.scoreSummary,
          comments: r.comments,
        })),
      documents: docRows
        .filter((d) => d.doc.applicationId === app.id)
        .map(({ doc, type }) => {
          const file = nameFile(
            "documents",
            `${a.childName} ${type} version ${doc.version}`,
            doc.mimeType
          );
          files.push({
            name: file,
            read: async () =>
              decryptBuffer(
                await stored(doc.storagePath!),
                doc.encryptionIv!,
                doc.encryptionAuthTag!
              ),
          });
          return {
            type,
            originalFilename: doc.originalFilename,
            version: doc.version,
            isCurrent: doc.isCurrent,
            status: doc.status,
            rejectionReason: doc.rejectionReason,
            uploadedAt: iso(doc.uploadedAt),
            file,
          };
        }),
    })),
    applicationForms: forms,
    consents: consentRows.map((c) => ({
      at: iso(c.createdAt),
      guardian: guardianName.get(c.guardianId) ?? null,
      purpose: c.purpose,
      action: c.action,
      channel: c.channel,
      wordingVersion: c.wordingVersion,
      wording: c.wordingText,
    })),
    history: activityRows.map((h) => ({
      at: iso(h.createdAt),
      application: applicationRef(h.applicationId),
      type: h.type,
      direction: h.direction,
      summary: h.summary,
      details: h.body,
      outcome: h.outcome,
    })),
    handoverNotes: handoverRows.map((h) => ({ at: iso(h.createdAt), note: h.note })),
    tasks: taskRows.map((t) => ({
      title: t.title,
      type: t.type,
      dueAt: iso(t.dueAt),
      status: t.status,
      outcome: t.outcome,
    })),
    emailsToFamily: sentRows.map((m) => ({
      createdAt: iso(m.createdAt),
      sentAt: iso(m.sentAt),
      status: m.status,
      to: m.toEmail,
      guardian: guardianName.get(m.guardianId) ?? null,
      application: applicationRef(m.applicationId),
      subject: m.subject,
      body: m.body,
    })),
    emailsFromFamily: receivedRows.map((e) => ({
      receivedAt: iso(e.receivedAt),
      from: e.fromEmail,
      fromName: e.fromName,
      subject: e.subject,
      body: e.bodyText,
      attachments: attachmentRows
        .filter((t) => t.inboundEmailId === e.id)
        .map((t) => {
          // A filed attachment is already among the child's documents
          const included = t.status === "unfiled" && t.storageKey;
          const file = included
            ? nameFile("email-attachments", path.parse(t.originalFilename).name, t.mimeType)
            : null;
          if (file) {
            files.push({
              name: file,
              read: async () => unpackEncryptedBlob(await stored(t.storageKey!)),
            });
          }
          return { filename: t.originalFilename, status: t.status, file };
        }),
    })),
    socialMedia: socialRows.map((i) => ({
      at: iso(i.occurredAt),
      from: socialSourceLabel(i.platform as SocialPlatform, i.kind as SocialKind),
      accountName: i.authorName,
      text: i.bodyText,
      link: i.permalink,
      repliedAt: iso(i.repliedAt),
    })),
    followUpSequences: sequenceRows.map((s) => ({
      name: s.name,
      application: applicationRef(s.applicationId),
      guardian: s.guardianId ? (guardianName.get(s.guardianId) ?? null) : null,
      status: s.status,
      startedAt: iso(s.startedAt),
      completedAt: iso(s.completedAt),
      stoppedAt: iso(s.stoppedAt),
      // The default reasons end with a staff member's name, which is left out like elsewhere
      stopReason:
        s.stopReason?.replace(/^(Stopped (?:all running ".*" sequences )?by) .+$/, "$1 staff") ??
        null,
    })),
    emailAddressesThatOptedOut: optOutRows.map((o) => ({
      email: o.emailNormalised,
      at: iso(o.optedOutAt),
    })),
    emailAddressesThatBounced: blockRows.map((b) => ({
      email: b.emailNormalised,
      at: iso(b.blockedAt),
      reason: b.reason,
      clearedAt: iso(b.clearedAt),
    })),
    dataRequests: requestRows.map((r) => ({
      type: r.type,
      from: r.requesterName,
      contact: r.requesterContact,
      details: r.details,
      receivedAt: iso(r.receivedAt),
      status: r.status,
      outcome: r.outcome,
    })),
    /** What could not be read. Stored files are added when the ZIP is made. */
    filesMissing,
  };
  return { data, files, religionHealthApplicationIds };
}

export type FamilyExportData = Awaited<ReturnType<typeof collectFamilyData>>["data"];

const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** "askedForNoMessagesAt" -> "Asked for no messages" */
function fieldLabel(key: string): string {
  const words = key
    .replace(/At$/, "")
    .replace(/([A-Z])/g, (c) => ` ${c.toLowerCase()}`)
    .trim();
  const label = words || "Date";
  return label === "at" ? "Date" : label[0].toUpperCase() + label.slice(1);
}

function fieldValue(value: unknown): string {
  if (value === null || value === undefined || value === "" || value === false) return "";
  if (value === true) return "Yes";
  if (Array.isArray(value)) return value.map(fieldValue).filter(Boolean).join(", ");
  if (typeof value === "object") {
    return Object.entries(value)
      .map(([k, v]) => `${k}: ${fieldValue(v)}`)
      .join(", ");
  }
  const text = String(value);
  if (ISO_DATE_TIME.test(text)) return formatDateTimeNairobi(text);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return formatDateNairobi(text);
  return /^[a-z]+(_[a-z]+)+$/.test(text) ? text.replace(/_/g, " ") : text;
}

/** The PDF's built-in font has no letters outside Western European ones. */
function printable(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\t/g, "  ")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\n\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/gu, "?");
}

const isRecordList = (value: unknown): value is Array<Record<string, unknown>> =>
  Array.isArray(value) && value.length > 0 && typeof value[0] === "object" && value[0] !== null;

export async function renderFamilyPdf(data: FamilyExportData): Promise<Buffer> {
  const PDFDocument = (await import("pdfkit")).default;
  const doc = new PDFDocument({
    size: "A4",
    margin: 44,
    bufferPages: true,
    info: { Title: "Personal data held by Moi Educational Centre", Author: data.school },
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const bottom = doc.page.height - 60;
  const keepTogether = (height: number) => {
    if (doc.y + height > bottom) doc.addPage();
  };

  const crest = path.join(process.cwd(), "public", "brand", "mec-logo-256.png");
  if (fs.existsSync(crest)) doc.image(crest, 44, 44, { width: 42 });
  doc.fillColor("#2457C5").font("Helvetica-Bold").fontSize(17);
  doc.text(printable(data.family.name), 98, 46);
  doc.fillColor("#777777").font("Helvetica").fontSize(9.5);
  doc.text(
    `Personal data held by ${data.school} in PREMIUM EDUCATIONAL INSTITUTION CRM on ${formatDateTimeNairobi(data.createdAt)} (Nairobi time)`,
    98
  );
  doc.x = 44;
  doc.y = Math.max(doc.y + 14, 104);

  const heading = (text: string) => {
    keepTogether(60);
    doc.moveDown(0.8);
    doc.fillColor("#102D6B").font("Helvetica-Bold").fontSize(13).text(text, 44);
    doc.moveDown(0.3);
  };
  const line = (label: string, value: string, x: number) => {
    keepTogether(16);
    doc.fillColor("#777777").font("Helvetica-Bold").fontSize(9);
    doc.text(`${label}: `, x, doc.y, { continued: true, width: 551 - x });
    doc.fillColor("#1D1D1F").font("Helvetica").text(printable(value));
  };
  const record = (fields: Record<string, unknown>, x = 44) => {
    keepTogether(34);
    for (const [key, value] of Object.entries(fields)) {
      if (isRecordList(value)) {
        doc.moveDown(0.3);
        keepTogether(34);
        doc.fillColor("#2457C5").font("Helvetica-Bold").fontSize(9.5).text(fieldLabel(key), x);
        for (const item of value) record(item, x + 14);
      } else {
        const text = fieldValue(value);
        if (text) line(fieldLabel(key), text, x);
      }
    }
    doc.moveDown(0.5);
  };

  heading("Family");
  record(data.family);
  const parts: Array<[string, Array<Record<string, unknown>>]> = [
    ["Parents and guardians", data.guardians],
    ["Children", data.children],
    ["Applications", data.applications],
    ["Application forms", data.applicationForms],
    ["Consent", data.consents],
    ["Emails from the school", data.emailsToFamily],
    ["Emails from the family", data.emailsFromFamily],
    ["Social media comments and messages", data.socialMedia],
    ["Follow-up sequences", data.followUpSequences],
    ["Calls, notes and changes", data.history],
    ["Notes between staff", data.handoverNotes],
    ["Tasks for staff", data.tasks],
    ["Email addresses that asked for no messages", data.emailAddressesThatOptedOut],
    ["Email addresses that bounced", data.emailAddressesThatBounced],
    ["Requests about this data", data.dataRequests],
  ];
  for (const [title, items] of parts) {
    heading(title);
    if (items.length === 0) {
      doc.fillColor("#777777").font("Helvetica").fontSize(9).text("Nothing held.", 44);
    }
    for (const item of items) record(item);
  }
  if (data.filesMissing.length > 0) {
    heading("Files that could not be included");
    for (const name of data.filesMissing) line("File", name, 44);
  }

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    doc.switchToPage(pages.start + i);
    // Writing below the margin would otherwise start a new page
    doc.page.margins.bottom = 0;
    doc.fillColor("#777777").font("Helvetica").fontSize(8);
    doc.text(`Confidential. Page ${i + 1} of ${pages.count}`, 44, doc.page.height - 34, {
      width: 507,
      align: "right",
      lineBreak: false,
    });
  }
  doc.end();
  return finished;
}

const toJson = (data: FamilyExportData) => Buffer.from(JSON.stringify(data, null, 2), "utf8");

async function renderFamilyZip(data: FamilyExportData, files: ExportFile[]): Promise<Buffer> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const file of files) {
    try {
      zip.file(file.name, await file.read());
    } catch (err) {
      // One damaged file must not stop the family from getting the rest, but they are told.
      console.error(`Family export: could not read a stored file for ${file.name}:`, err);
      data.filesMissing.push(file.name);
    }
  }
  zip.file("family-data.pdf", await renderFamilyPdf(data));
  zip.file("family-data.json", toJson(data));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export async function exportFamilyData(
  requestId: string,
  format: FamilyExportFormat,
  actor: SessionUser
): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
  const { request, familyId } = await assertExportAllowed(requestId, actor);
  const { data, files, religionHealthApplicationIds } = await collectFamilyData(familyId);
  const buffer =
    format === "zip"
      ? await renderFamilyZip(data, files)
      : format === "pdf"
        ? await renderFamilyPdf(data)
        : toJson(data);

  for (const applicationId of religionHealthApplicationIds) {
    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "application_form.religion_health_read",
      entityType: "application",
      entityId: applicationId,
      afterJson: { requestId: request.id },
    });
  }
  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "family.data_export",
    entityType: "family",
    entityId: familyId,
    afterJson: {
      requestId: request.id,
      format,
      files: format === "zip" ? files.filter((f) => !data.filesMissing.includes(f.name)).length : 0,
      filesMissing: data.filesMissing.length,
    },
  });
  return {
    buffer,
    contentType: { zip: "application/zip", pdf: "application/pdf", json: "application/json" }[format],
    // No names, because downloads are listed in the browser and its history
    filename: `mec-one-family-data-${getNairobiParts(new Date()).ymd}.${format}`,
  };
}
