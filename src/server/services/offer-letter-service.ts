import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  children,
  documents,
  documentTypes,
  families,
  grades,
  guardians,
  intakes,
  templates,
  users,
} from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import { encryptBuffer } from "@/server/crypto/file-crypto";
import { logAudit } from "./audit-service";
import { getUploadsDir } from "./document-service";
import {
  formatDateForLanguage,
  formatGradeForLanguage,
  formatIntakeForLanguage,
  type TemplateLanguage,
} from "./template-service";

export interface GeneratedOfferLetterResult {
  documentId: string;
  filename: string;
  hasDraftFooter: boolean;
  version: number;
  reusedUploadedLetter?: boolean;
  uploadedLetterDateWarning?: string | null;
}

/**
 * Checks whether an application already has a verified uploaded offer letter.
 * - On initial offer issue: reuses the verified uploaded letter instead of overwriting it.
 * - On offer extension: reuses the verified uploaded letter and returns a warning that it may still show the old expiry date.
 * - Otherwise generates a fresh encrypted PDF offer letter.
 */
export async function resolveOrGenerateOfferLetter(params: {
  applicationId: string;
  offerExpiresAt: Date;
  actor: Pick<SessionUser, "id" | "email" | "role" | "name">;
  isExtension?: boolean;
}): Promise<GeneratedOfferLetterResult> {
  const [docType] = await db
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.slug, "offer_letter"))
    .limit(1);

  if (docType) {
    const [existingCurrent] = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, params.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      )
      .limit(1);

    const isUploadedLetter =
      Boolean(existingCurrent?.storagePath) &&
      existingCurrent?.status === "verified" &&
      !(existingCurrent.originalFilename ?? "").startsWith("MEC-Offer-Letter-");

    if (existingCurrent && isUploadedLetter) {
      return {
        documentId: existingCurrent.id,
        filename: existingCurrent.originalFilename ?? "Offer-Letter.pdf",
        hasDraftFooter: false,
        version: existingCurrent.version,
        reusedUploadedLetter: true,
        uploadedLetterDateWarning: params.isExtension
          ? "An uploaded offer letter is already on file and may still show the old expiry date. Upload a replacement if needed."
          : null,
      };
    }
  }

  return generateAndStoreOfferLetter({
    applicationId: params.applicationId,
    offerExpiresAt: params.offerExpiresAt,
    actor: params.actor,
  });
}

/**
 * Generates a branded PDF offer letter for an application, encrypts it with AES-256-GCM,
 * and saves it as a versioned `documents` row (`document_type = offer_letter`).
 * Includes a "Draft template — awaiting school approval" footer until the offer template is approved (Q2).
 */
export async function generateAndStoreOfferLetter(params: {
  applicationId: string;
  offerExpiresAt: Date;
  actor: Pick<SessionUser, "id" | "email" | "role" | "name">;
}): Promise<GeneratedOfferLetterResult> {
  const [appRow] = await db
    .select({
      appId: applications.id,
      reference: applications.reference,
      familyId: applications.familyId,
      childName: children.name,
      gradeName: grades.name,
      intakeName: intakes.name,
      ownerName: users.name,
      primaryGuardianId: families.primaryGuardianId,
      familyDisplayName: families.displayName,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .leftJoin(intakes, eq(intakes.id, applications.intakeId))
    .leftJoin(users, eq(users.id, applications.ownerId))
    .where(eq(applications.id, params.applicationId))
    .limit(1);

  if (!appRow) {
    throw new Error("Application not found for offer letter generation.");
  }

  // Find primary guardian for name and preferred language
  const guardRows = await db
    .select()
    .from(guardians)
    .where(eq(guardians.familyId, appRow.familyId));
  const primaryGuardian =
    guardRows.find((g) => g.id === appRow.primaryGuardianId) ?? guardRows[0] ?? null;
  const lang: TemplateLanguage = primaryGuardian?.preferredLanguage === "sw" ? "sw" : "en";

  // Check if active offer_issued template for this language is approved
  const [offerTpl] = await db
    .select({ approvalStatus: templates.approvalStatus })
    .from(templates)
    .where(
      and(
        eq(templates.slug, "offer_issued"),
        eq(templates.language, lang),
        eq(templates.isActive, true)
      )
    )
    .orderBy(desc(templates.version))
    .limit(1);

  const hasDraftFooter = offerTpl?.approvalStatus !== "approved";

  // Ensure offer_letter document type exists
  let [docType] = await db
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.slug, "offer_letter"))
    .limit(1);
  if (!docType) {
    [docType] = await db
      .insert(documentTypes)
      .values({
        slug: "offer_letter",
        name: "Offer letter",
        requiredBeforeStage: null,
        exemptSectionSlugs: [],
        sortOrder: 90,
        isActive: true,
      })
      .returning();
  }

  const guardianName = primaryGuardian?.name ?? appRow.familyDisplayName;
  const gradeLabel = formatGradeForLanguage(appRow.gradeName ?? "TBC", lang);
  const intakeLabel = formatIntakeForLanguage(appRow.intakeName ?? "TBC", lang);
  const expiryLabel = formatDateForLanguage(params.offerExpiresAt, lang);
  const issuedLabel = formatDateForLanguage(new Date(), lang);
  const officerName = appRow.ownerName ?? params.actor.name ?? "Admissions Office";

  const PDFDocument = (await import("pdfkit")).default;
  const pdfBuffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 54,
      info: {
        Title: `Offer Letter — ${appRow.reference}`,
        Author: "Moi Educational Centre",
      },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // School crest
    const crestPath = path.join(process.cwd(), "public", "brand", "mec-logo-256.png");
    if (fs.existsSync(crestPath)) {
      try {
        doc.image(crestPath, 54, 48, { width: 48 });
      } catch {
        // non-fatal
      }
    }

    doc
      .fillColor("#2457C5")
      .font("Helvetica-Bold")
      .fontSize(17)
      .text("MOI EDUCATIONAL CENTRE", 114, 52);
    doc
      .fillColor("#777777")
      .font("Helvetica")
      .fontSize(10)
      .text(lang === "sw" ? "Ofisi ya Udahili · Nairobi, Kenya" : "Admissions Office · Nairobi, Kenya", 114, 74);

    doc
      .strokeColor("#2457C5")
      .lineWidth(1.5)
      .moveTo(54, 108)
      .lineTo(541, 108)
      .stroke();

    doc.y = 128;
    doc.fillColor("#777777").font("Helvetica").fontSize(10);
    doc.text(`${lang === "sw" ? "Tarehe" : "Date"}: ${issuedLabel}`, 54);
    doc.text(`${lang === "sw" ? "Kumbukumbu" : "Reference"}: ${appRow.reference}`, 54);

    doc.moveDown(1.4);
    doc
      .fillColor("#1D1D1F")
      .font("Helvetica-Bold")
      .fontSize(13)
      .text(
        lang === "sw"
          ? `BARUA YA NAFASI YA KUJIUNGA — ${appRow.childName.toUpperCase()}`
          : `OFFER OF A PLACE — ${appRow.childName.toUpperCase()}`,
        54
      );

    doc.moveDown(1);
    doc.font("Helvetica").fontSize(11).fillColor("#1D1D1F");
    if (lang === "sw") {
      doc.text(`Habari ${guardianName},`, { lineGap: 4 });
      doc.moveDown(0.7);
      doc.text(
        `Tunafurahi kukufahamisha kuwa ${appRow.childName} amepewa nafasi ya kujiunga na Moi Educational Centre katika ${gradeLabel} kwa ${intakeLabel}.`,
        { lineGap: 5 }
      );
      doc.moveDown(0.7);
      doc.text(
        `Nafasi hii itashikiliwa hadi tarehe ${expiryLabel}. Tafadhali wasiliana na Ofisi ya Udahili kuthibitisha kukubali kwako au iwapo una swali lolote kuhusu hatua zinazofuata.`,
        { lineGap: 5 }
      );
      doc.moveDown(1.4);
      doc.text("Kwa heshima,", { lineGap: 4 });
      doc.moveDown(0.5);
      doc.font("Helvetica-Bold").text(officerName);
      doc.font("Helvetica").fillColor("#777777").text("Ofisi ya Udahili, Moi Educational Centre");
    } else {
      doc.text(`Dear ${guardianName},`, { lineGap: 4 });
      doc.moveDown(0.7);
      doc.text(
        `We are pleased to offer ${appRow.childName} a place at Moi Educational Centre in ${gradeLabel} for ${intakeLabel}.`,
        { lineGap: 5 }
      );
      doc.moveDown(0.7);
      doc.text(
        `This place is held until ${expiryLabel}. Please contact the Admissions Office to confirm your acceptance or if you have any questions about the next steps.`,
        { lineGap: 5 }
      );
      doc.moveDown(1.4);
      doc.text("Warm regards,", { lineGap: 4 });
      doc.moveDown(0.5);
      doc.font("Helvetica-Bold").text(officerName);
      doc.font("Helvetica").fillColor("#777777").text("Admissions Office, Moi Educational Centre");
    }

    if (hasDraftFooter) {
      const prevBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc
        .fillColor("#2457C5")
        .font("Helvetica-Oblique")
        .fontSize(8.5)
        .text("Draft template — awaiting school approval", 54, 795, {
          width: 487,
          align: "center",
          lineBreak: false,
        });
      doc.page.margins.bottom = prevBottom;
    }

    doc.end();
  });

  const encrypted = encryptBuffer(pdfBuffer);
  const uploadsRoot = getUploadsDir();
  await fsp.mkdir(uploadsRoot, { recursive: true });
  const storageFilename = `${crypto.randomUUID()}.enc`;
  await fsp.writeFile(path.join(uploadsRoot, storageFilename), encrypted.ciphertext, {
    mode: 0o600,
  });
  const stored = {
    storagePath: storageFilename,
    ivHex: encrypted.ivHex,
    authTagHex: encrypted.authTagHex,
  };
  const safeRef = appRow.reference.replace(/[^A-Za-z0-9_-]/g, "");
  const filename = `MEC-Offer-Letter-${safeRef}.pdf`;

  const savedDoc = await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, params.applicationId),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      )
      .limit(1);

    const nextVersion = existing[0] ? existing[0].version + 1 : 1;

    if (existing[0]) {
      await tx
        .update(documents)
        .set({ isCurrent: false, updatedAt: new Date() })
        .where(eq(documents.id, existing[0].id));
    }

    // Item 9: Do NOT mark a generated letter with the draft footer as "verified".
    const docStatus = hasDraftFooter ? "pending" : "verified";

    const [inserted] = await tx
      .insert(documents)
      .values({
        applicationId: params.applicationId,
        documentTypeId: docType.id,
        originalFilename: filename,
        mimeType: "application/pdf",
        sizeBytes: pdfBuffer.length,
        storagePath: stored.storagePath,
        encryptionIv: stored.ivHex,
        encryptionAuthTag: stored.authTagHex,
        status: docStatus,
        version: nextVersion,
        isCurrent: true,
        uploadedBy: params.actor.id,
        uploadedAt: new Date(),
        verifiedBy: hasDraftFooter ? null : params.actor.id,
        verifiedAt: hasDraftFooter ? null : new Date(),
      })
      .returning();

    if (existing[0]) {
      await tx
        .update(documents)
        .set({ replacedByDocumentId: inserted.id })
        .where(eq(documents.id, existing[0].id));
    }

    return inserted;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "document.offer_letter_generated",
    entityType: "document",
    entityId: savedDoc.id,
    afterJson: {
      applicationId: params.applicationId,
      filename,
      version: savedDoc.version,
      hasDraftFooter,
    },
  });

  return {
    documentId: savedDoc.id,
    filename,
    hasDraftFooter,
    version: savedDoc.version,
  };
}
