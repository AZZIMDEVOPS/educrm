import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  documents,
  documentTypes,
  users,
} from "@/db/schema";
import { encryptBuffer, decryptBuffer } from "@/server/crypto/file-crypto";
import { assertSafeUploadedFile } from "@/server/security/file-guard";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";

/** The file itself is not acceptable. The message is safe to show to a parent. */
export class DocumentFileError extends Error {}

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB

export type AllowedDocumentMime = "application/pdf" | "image/jpeg" | "image/png";

/**
 * Checks the actual file header (magic bytes) on the server rather than trusting
 * the browser's Content-Type or filename extension.
 */
export function detectRealMimeType(buffer: Buffer): AllowedDocumentMime | null {
  if (buffer.length < 8) return null;

  // PDF: %PDF-
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return "application/pdf";
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }

  return null;
}

export function getUploadsDir(): string {
  const configured = process.env.UPLOADS_DIR?.trim();
  if (configured) return path.resolve(configured);
  if (process.env.VERCEL === "1") return path.resolve("/tmp", "mec-uploads");
  return path.resolve(process.cwd(), "uploads");
}

/**
 * Resolves a stored document path safely inside `uploadsDir`, supporting both flat
 * `<uuid>.enc` files and legacy nested paths such as `offer-letters/<appId>/<uuid>.enc`,
 * while blocking any path traversal outside `uploadsDir`.
 */
export function resolveSafeUploadPath(uploadsDir: string, storagePath: string): string {
  const root = path.resolve(uploadsDir);
  const normalised = storagePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const candidate = path.resolve(root, normalised);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new Error("Invalid document storage path.");
  }
  return candidate;
}

/**
 * Reads, decrypts, and verifies that a stored document is a valid PDF (%PDF- header).
 * Used before releasing or dispatching any outbound email with a PDF attachment.
 */
export async function readAndValidatePdfDocument(
  documentId: string,
  uploadsDirOverride?: string
): Promise<{
  documentId: string;
  buffer: Buffer;
  filename: string;
  mimeType: string;
}> {
  const [docRow] = await db
    .select()
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1);

  if (!docRow || !docRow.storagePath || !docRow.encryptionIv || !docRow.encryptionAuthTag) {
    throw new Error("Attached document file is missing on the server.");
  }

  const uploadsDir = uploadsDirOverride ?? getUploadsDir();
  const fullPath = resolveSafeUploadPath(uploadsDir, docRow.storagePath);
  let ciphertext: Buffer;
  try {
    ciphertext = await fs.readFile(fullPath);
  } catch {
    throw new Error("Attached PDF file could not be read from storage.");
  }

  let plaintext: Buffer;
  try {
    plaintext = decryptBuffer(ciphertext, docRow.encryptionIv, docRow.encryptionAuthTag);
  } catch {
    throw new Error("Attached PDF file could not be decrypted.");
  }

  if (plaintext.length === 0 || detectRealMimeType(plaintext) !== "application/pdf") {
    throw new Error("Attached file is not a valid PDF document.");
  }

  return {
    documentId: docRow.id,
    buffer: plaintext,
    filename: docRow.originalFilename ?? "MEC-Offer-Letter.pdf",
    mimeType: "application/pdf",
  };
}

/**
 * Read-only startup check for scheduled jobs (mec-one-offers.service).
 * Writes nothing: confirms the uploads folder is readable and decrypts one existing
 * stored document (if any exist) to verify both the volume mount and FILE_ENCRYPTION_KEY.
 */
export async function verifyUploadsReadAccess(uploadsDirOverride?: string): Promise<{
  uploadsDir: string;
  checkedDocumentId: string | null;
}> {
  const uploadsDir = uploadsDirOverride ?? getUploadsDir();
  try {
    await fs.access(uploadsDir, fsSync.constants.R_OK);
  } catch {
    throw new Error(
      `Startup check failed: uploads directory (${uploadsDir}) is not readable. Check volume mount, UPLOADS_DIR, and permissions for UID 1001.`
    );
  }

  const [sample] = await db
    .select({
      id: documents.id,
      storagePath: documents.storagePath,
      encryptionIv: documents.encryptionIv,
      encryptionAuthTag: documents.encryptionAuthTag,
    })
    .from(documents)
    .where(isNotNull(documents.storagePath))
    .orderBy(desc(documents.uploadedAt))
    .limit(1);

  if (!sample || !sample.storagePath || !sample.encryptionIv || !sample.encryptionAuthTag) {
    return { uploadsDir, checkedDocumentId: null };
  }

  const fullPath = resolveSafeUploadPath(uploadsDir, sample.storagePath);
  let ciphertext: Buffer;
  try {
    ciphertext = await fs.readFile(fullPath);
  } catch {
    throw new Error(
      `Startup check failed: could not read stored document ${sample.id} at ${fullPath}. Check uploads mount and permissions.`
    );
  }

  try {
    decryptBuffer(ciphertext, sample.encryptionIv, sample.encryptionAuthTag);
  } catch {
    throw new Error(
      `Startup check failed: could not decrypt stored document ${sample.id}. Check that FILE_ENCRYPTION_KEY matches the web app.`
    );
  }

  return { uploadsDir, checkedDocumentId: sample.id };
}

function sanitiseFilename(raw: string, mimeType: AllowedDocumentMime): string {
  const base = path.basename(raw || "document").replace(/[^\w.\- ]+/g, "_").trim();
  const ext =
    mimeType === "application/pdf"
      ? ".pdf"
      : mimeType === "image/jpeg"
        ? ".jpg"
        : ".png";
  const cleaned = (base || `document${ext}`).slice(0, 140);
  return cleaned;
}

/**
 * Ensures an application has current checklist rows for every active document type.
 * Safe and idempotent — covers applications created via /enquire as well as staff.
 */
export async function ensureApplicationDocumentChecklist(applicationId: string) {
  const [activeTypes, existing] = await Promise.all([
    db
      .select({ id: documentTypes.id })
      .from(documentTypes)
      .where(eq(documentTypes.isActive, true))
      .orderBy(asc(documentTypes.sortOrder)),
    db
      .select({ documentTypeId: documents.documentTypeId })
      .from(documents)
      .where(and(eq(documents.applicationId, applicationId), eq(documents.isCurrent, true))),
  ]);

  const existingSet = new Set(existing.map((e) => e.documentTypeId));
  const missing = activeTypes.filter((t) => !existingSet.has(t.id));
  if (missing.length === 0) return;

  await db.insert(documents).values(
    missing.map((t) => ({
      applicationId,
      documentTypeId: t.id,
      status: "missing" as const,
      version: 1,
      isCurrent: true,
    }))
  );
}

/**
 * Uploads an encrypted document for an application's checklist slot.
 * Replacing an existing uploaded document keeps the old encrypted file and row
 * (`is_current = false`) and inserts a new version (`version + 1`).
 */
export async function uploadApplicationDocument(params: {
  familyId: string;
  applicationId: string;
  documentTypeId: string;
  originalFilename: string;
  buffer: Buffer;
  actor: SessionUser;
}) {
  const { family, permissions } = await evaluateFamilyAccess(params.familyId, params.actor);

  // Allowed: Super Admin, Head of Admissions, Admissions Officer (assigned only),
  // Front Office (families they created only — already verified by evaluateFamilyAccess).
  const canUpload =
    params.actor.role === "super_admin" ||
    params.actor.role === "head_of_admissions" ||
    (params.actor.role === "admissions_officer" && !permissions.isUnassignedViewOnly) ||
    params.actor.role === "front_office";

  if (!canUpload) {
    throw new ForbiddenError("You do not have permission to upload documents for this family.");
  }

  return storeApplicationDocument({ ...params, familyId: family.id });
}

/**
 * Checks, encrypts and saves a file. The caller has already checked that this person may upload:
 * `actor` is the member of staff, or empty when the family used their application link.
 */
export async function storeApplicationDocument(params: {
  familyId: string;
  applicationId: string;
  documentTypeId: string;
  originalFilename: string;
  buffer: Buffer;
  actor: SessionUser | null;
}) {
  if (!params.buffer || params.buffer.length === 0) {
    throw new DocumentFileError("The uploaded file is empty.");
  }
  if (params.buffer.length > MAX_DOCUMENT_BYTES) {
    throw new DocumentFileError("Files must be 10 MB or smaller.");
  }

  const realMime = detectRealMimeType(params.buffer);
  if (!realMime) {
    throw new DocumentFileError("Only PDF, JPG, and PNG files are accepted.");
  }
  try {
    assertSafeUploadedFile(params.originalFilename, params.buffer, realMime);
  } catch (err) {
    throw new DocumentFileError(
      err instanceof Error ? err.message : "File rejected by security check."
    );
  }

  const [app] = await db
    .select({ id: applications.id, familyId: applications.familyId, reference: applications.reference })
    .from(applications)
    .where(and(eq(applications.id, params.applicationId), eq(applications.familyId, params.familyId)))
    .limit(1);
  if (!app) {
    throw new NotFoundError("Application not found on this family.");
  }

  const [docType] = await db
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.id, params.documentTypeId))
    .limit(1);
  if (!docType) {
    throw new NotFoundError("Document type not found.");
  }

  const cleanName = sanitiseFilename(params.originalFilename, realMime);
  const { ciphertext, ivHex, authTagHex } = encryptBuffer(params.buffer);
  const storageFilename = `${crypto.randomUUID()}.enc`;
  const uploadsDir = getUploadsDir();
  await fs.mkdir(uploadsDir, { recursive: true });
  await fs.writeFile(path.join(uploadsDir, storageFilename), ciphertext, { mode: 0o600 });

  const now = new Date();

  const savedDoc = await db.transaction(async (tx) => {
    const [existingCurrent] = await tx
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.applicationId, app.id),
          eq(documents.documentTypeId, docType.id),
          eq(documents.isCurrent, true)
        )
      )
      .orderBy(desc(documents.version))
      .limit(1);

    let resultRow;
    let isReplacement = false;

    if (existingCurrent && !existingCurrent.storagePath) {
      // Populate empty "missing" slot in place
      const [updated] = await tx
        .update(documents)
        .set({
          originalFilename: cleanName,
          mimeType: realMime,
          sizeBytes: params.buffer.length,
          storagePath: storageFilename,
          encryptionIv: ivHex,
          encryptionAuthTag: authTagHex,
          status: "pending",
          rejectionReason: null,
          uploadedBy: params.actor?.id ?? null,
          uploadedByFamily: !params.actor,
          uploadedAt: now,
          verifiedBy: null,
          verifiedAt: null,
          updatedAt: now,
        })
        .where(eq(documents.id, existingCurrent.id))
        .returning();
      resultRow = updated;
    } else if (existingCurrent && existingCurrent.storagePath) {
      // Keep old encrypted file and row intact; flip isCurrent=false BEFORE inserting
      // the new current version so documents_one_current_per_type_idx is always satisfied.
      isReplacement = true;
      await tx
        .update(documents)
        .set({
          isCurrent: false,
          updatedAt: now,
        })
        .where(eq(documents.id, existingCurrent.id));

      const [inserted] = await tx
        .insert(documents)
        .values({
          applicationId: app.id,
          documentTypeId: docType.id,
          originalFilename: cleanName,
          mimeType: realMime,
          sizeBytes: params.buffer.length,
          storagePath: storageFilename,
          encryptionIv: ivHex,
          encryptionAuthTag: authTagHex,
          status: "pending",
          version: existingCurrent.version + 1,
          isCurrent: true,
          uploadedBy: params.actor?.id ?? null,
          uploadedByFamily: !params.actor,
          uploadedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await tx
        .update(documents)
        .set({
          replacedByDocumentId: inserted.id,
          updatedAt: now,
        })
        .where(eq(documents.id, existingCurrent.id));

      resultRow = inserted;
    } else {
      const [inserted] = await tx
        .insert(documents)
        .values({
          applicationId: app.id,
          documentTypeId: docType.id,
          originalFilename: cleanName,
          mimeType: realMime,
          sizeBytes: params.buffer.length,
          storagePath: storageFilename,
          encryptionIv: ivHex,
          encryptionAuthTag: authTagHex,
          status: "pending",
          version: 1,
          isCurrent: true,
          uploadedBy: params.actor?.id ?? null,
          uploadedByFamily: !params.actor,
          uploadedAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      resultRow = inserted;
    }

    await tx.insert(activities).values({
      familyId: params.familyId,
      applicationId: app.id,
      type: "document",
      direction: "internal",
      summary:
        (isReplacement
          ? `${docType.name} replaced (v${resultRow.version})`
          : `${docType.name} uploaded`) + (params.actor ? "" : " by the family"),
      body: `${cleanName} (${Math.max(1, Math.round(params.buffer.length / 1024))} KB) — awaiting verification.`,
      createdBy: params.actor?.id ?? null,
    });

    await tx
      .update(applications)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(applications.id, app.id));

    return resultRow;
  });

  await logAudit({
    userId: params.actor?.id ?? null,
    userEmail: params.actor?.email,
    userRole: params.actor?.role,
    action: "document.upload",
    entityType: "document",
    entityId: savedDoc.id,
    afterJson: {
      familyId: params.familyId,
      applicationId: app.id,
      documentType: docType.slug,
      version: savedDoc.version,
      mimeType: realMime,
      sizeBytes: params.buffer.length,
    },
  });

  // A form that only waited for this document is now complete (APP-03)
  const { completeApplicationIfReady } = await import("./application-form-service");
  await completeApplicationIfReady(app.id, params.actor);

  return {
    id: savedDoc.id,
    documentTypeId: docType.id,
    name: docType.name,
    status: savedDoc.status,
    version: savedDoc.version,
    originalFilename: savedDoc.originalFilename,
    sizeBytes: savedDoc.sizeBytes,
  };
}

/**
 * Verifies or rejects a document (Super Admin, Head of Admissions, or assigned Officer).
 * Front Office, Marketing, Leadership, and unassigned officers are forbidden.
 */
export async function reviewDocument(params: {
  documentId: string;
  decision: "verified" | "rejected";
  rejectionReason?: string;
  actor: SessionUser;
}) {
  if (
    params.actor.role !== "super_admin" &&
    params.actor.role !== "head_of_admissions" &&
    params.actor.role !== "admissions_officer"
  ) {
    throw new ForbiddenError("You do not have permission to verify or reject documents.");
  }

  const [docRow] = await db
    .select({
      doc: documents,
      familyId: applications.familyId,
      docTypeName: documentTypes.name,
      docTypeSlug: documentTypes.slug,
    })
    .from(documents)
    .innerJoin(applications, eq(documents.applicationId, applications.id))
    .innerJoin(documentTypes, eq(documents.documentTypeId, documentTypes.id))
    .where(eq(documents.id, params.documentId))
    .limit(1);

  if (!docRow) {
    throw new NotFoundError("Document not found.");
  }

  const { permissions } = await evaluateFamilyAccess(docRow.familyId, params.actor);
  if (permissions.isUnassignedViewOnly) {
    throw new ForbiddenError("Assign this family before verifying or rejecting documents.");
  }

  if (!docRow.doc.storagePath) {
    throw new Error("Upload a file before verifying or rejecting this document.");
  }

  const reason = params.rejectionReason?.trim() || null;
  if (params.decision === "rejected" && !reason) {
    throw new Error("Enter a reason when rejecting a document.");
  }

  const now = new Date();
  const [updated] = await db.transaction(async (tx) => {
    const res = await tx
      .update(documents)
      .set({
        status: params.decision,
        rejectionReason: params.decision === "rejected" ? reason : null,
        verifiedBy: params.actor.id,
        verifiedAt: now,
        updatedAt: now,
      })
      .where(eq(documents.id, docRow.doc.id))
      .returning();

    await tx.insert(activities).values({
      familyId: docRow.familyId,
      applicationId: docRow.doc.applicationId,
      type: "document",
      direction: "internal",
      summary:
        params.decision === "verified"
          ? `${docRow.docTypeName} verified (v${docRow.doc.version})`
          : `${docRow.docTypeName} rejected (v${docRow.doc.version})`,
      body: reason,
      createdBy: params.actor.id,
    });

    return res;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: params.decision === "verified" ? "document.verify" : "document.reject",
    entityType: "document",
    entityId: updated.id,
    beforeJson: { status: docRow.doc.status, rejectionReason: docRow.doc.rejectionReason },
    afterJson: { status: updated.status, rejectionReason: updated.rejectionReason },
  });

  // Fix 3: If an offer letter is verified while an offer email is waiting, switch it to the verified letter,
  // update its contentHash, and return it to "Waiting to release" if it was scheduled.
  if (params.decision === "verified" && docRow.docTypeSlug === "offer_letter") {
    const { switchWaitingOfferEmailsToVerifiedLetter } = await import("./message-service");
    await switchWaitingOfferEmailsToVerifiedLetter(docRow.doc.applicationId, updated.id);
  }

  return updated;
}

/**
 * Decrypts and streams a document (current or previous version) for permitted roles.
 * Strictly forbidden for Front Office, Marketing, Leadership, and unassigned/other officers.
 * Every single view and download is logged in audit_logs (DOC-05).
 */
export async function readDocumentFile(params: {
  documentId: string;
  mode: "view" | "download";
  actor: SessionUser;
  uploadsDirOverride?: string;
}) {
  if (
    params.actor.role !== "super_admin" &&
    params.actor.role !== "head_of_admissions" &&
    params.actor.role !== "admissions_officer"
  ) {
    throw new ForbiddenError("You do not have permission to open documents.");
  }

  const [docRow] = await db
    .select({
      doc: documents,
      familyId: applications.familyId,
      docTypeName: documentTypes.name,
      docTypeSlug: documentTypes.slug,
    })
    .from(documents)
    .innerJoin(applications, eq(documents.applicationId, applications.id))
    .innerJoin(documentTypes, eq(documents.documentTypeId, documentTypes.id))
    .where(eq(documents.id, params.documentId))
    .limit(1);

  if (!docRow || !docRow.doc.storagePath || !docRow.doc.encryptionIv || !docRow.doc.encryptionAuthTag) {
    throw new NotFoundError("Document file not found.");
  }

  const { permissions } = await evaluateFamilyAccess(docRow.familyId, params.actor);
  if (permissions.isUnassignedViewOnly) {
    throw new ForbiddenError("Unassigned families are view-only; assign before opening documents.");
  }

  const uploadsDir = params.uploadsDirOverride ?? getUploadsDir();
  const fullPath = resolveSafeUploadPath(uploadsDir, docRow.doc.storagePath);
  const ciphertext = await fs.readFile(fullPath);
  const plaintext = decryptBuffer(
    ciphertext,
    docRow.doc.encryptionIv,
    docRow.doc.encryptionAuthTag
  );

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: params.mode === "download" ? "document.download" : "document.view",
    entityType: "document",
    entityId: docRow.doc.id,
    afterJson: {
      familyId: docRow.familyId,
      applicationId: docRow.doc.applicationId,
      documentType: docRow.docTypeName,
      version: docRow.doc.version,
      mode: params.mode,
    },
  });

  return {
    buffer: plaintext,
    mimeType: docRow.doc.mimeType ?? "application/octet-stream",
    filename: docRow.doc.originalFilename ?? `${docRow.docTypeName}.bin`,
  };
}

/**
 * Lets permitted staff choose which uploaded copy of a document is the current one
 * (for example, when combining two applications that both had a birth certificate).
 */
export async function setCurrentDocument(params: {
  documentId: string;
  actor: SessionUser;
}) {
  if (
    params.actor.role !== "super_admin" &&
    params.actor.role !== "head_of_admissions" &&
    params.actor.role !== "admissions_officer"
  ) {
    throw new ForbiddenError("You do not have permission to change the current document.");
  }

  const [docRow] = await db
    .select({
      doc: documents,
      familyId: applications.familyId,
      docTypeName: documentTypes.name,
      docTypeSlug: documentTypes.slug,
    })
    .from(documents)
    .innerJoin(applications, eq(documents.applicationId, applications.id))
    .innerJoin(documentTypes, eq(documents.documentTypeId, documentTypes.id))
    .where(eq(documents.id, params.documentId))
    .limit(1);

  if (!docRow || !docRow.doc.storagePath) {
    throw new NotFoundError("Document file not found.");
  }

  const { permissions } = await evaluateFamilyAccess(docRow.familyId, params.actor);
  if (permissions.isUnassignedViewOnly) {
    throw new ForbiddenError("Assign this family before changing documents.");
  }

  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .update(documents)
      .set({ isCurrent: false, updatedAt: now })
      .where(
        and(
          eq(documents.applicationId, docRow.doc.applicationId),
          eq(documents.documentTypeId, docRow.doc.documentTypeId)
        )
      );

    await tx
      .update(documents)
      .set({ isCurrent: true, updatedAt: now })
      .where(eq(documents.id, docRow.doc.id));

    await tx.insert(activities).values({
      familyId: docRow.familyId,
      applicationId: docRow.doc.applicationId,
      type: "document",
      direction: "internal",
      summary: `${docRow.docTypeName} current copy updated (v${docRow.doc.version})`,
      body: docRow.doc.originalFilename,
      createdBy: params.actor.id,
    });
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "document.set_current",
    entityType: "document",
    entityId: docRow.doc.id,
    afterJson: {
      familyId: docRow.familyId,
      applicationId: docRow.doc.applicationId,
      version: docRow.doc.version,
    },
  });

  return { ok: true };
}
