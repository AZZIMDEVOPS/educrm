import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { and, asc, eq, inArray, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  families,
  inAppAlerts,
  inboundAttachments,
  inboundEmails,
  users,
} from "@/db/schema";
import type { SessionUser } from "@/server/auth/session";
import type { InboundRawAttachment } from "@/server/adapters/inbound-mailbox-adapter";
import { decryptBuffer, encryptBuffer } from "@/server/crypto/file-crypto";
import { logAudit } from "./audit-service";
import {
  detectRealMimeType,
  getUploadsDir,
  MAX_DOCUMENT_BYTES,
  resolveSafeUploadPath,
  uploadApplicationDocument,
  type AllowedDocumentMime,
} from "./document-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";

export const MAX_ATTACHMENTS_PER_EMAIL = 10;
const WARN_UNFILED_DAYS = 60;
const DELETE_UNFILED_DAYS = 90;

/**
 * Classifies a disallowed attachment so the officer gets a clear reason naming
 * iPhone HEIC photos and Word files specifically (Part 2A).
 */
export function classifyDisallowedAttachment(
  filename: string,
  declaredMime: string,
  buffer: Buffer
): string {
  const lowerName = filename.toLowerCase();
  const lowerMime = declaredMime.toLowerCase();

  // Detect iPhone HEIC / HEIF by ISO BMFF ftyp box or extension/mime
  const ftyp =
    buffer.length >= 12 && buffer.subarray(4, 8).toString("ascii") === "ftyp"
      ? buffer.subarray(8, 12).toString("ascii").toLowerCase()
      : "";
  const isHeic =
    lowerName.endsWith(".heic") ||
    lowerName.endsWith(".heif") ||
    lowerMime.includes("heic") ||
    lowerMime.includes("heif") ||
    ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(ftyp);
  if (isHeic) {
    return "iPhone HEIC photo not supported — please ask the parent to send a PDF or JPG instead.";
  }

  // Detect Word documents (.doc / .docx) by extension, mime, OLE2 header, or ZIP + docx name
  const isOle2 =
    buffer.length >= 4 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0;
  const isZip =
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04;
  const isWord =
    lowerName.endsWith(".doc") ||
    lowerName.endsWith(".docx") ||
    lowerMime.includes("msword") ||
    lowerMime.includes("wordprocessingml") ||
    (isOle2 && lowerName.endsWith(".doc")) ||
    (isZip && lowerName.endsWith(".docx"));
  if (isWord) {
    return "Word file not supported — please ask the parent to send a PDF or JPG instead.";
  }

  return "Unsupported file type — only PDF, JPG and PNG files up to 10 MB are accepted.";
}

function packEncryptedBlob(plaintext: Buffer): Buffer {
  const { ciphertext, ivHex, authTagHex } = encryptBuffer(plaintext);
  return Buffer.concat([
    Buffer.from(ivHex, "hex"),
    Buffer.from(authTagHex, "hex"),
    ciphertext,
  ]);
}

export function unpackEncryptedBlob(packed: Buffer): Buffer {
  if (packed.length < 28) {
    throw new Error("Encrypted attachment file is corrupted.");
  }
  const ivHex = packed.subarray(0, 12).toString("hex");
  const authTagHex = packed.subarray(12, 28).toString("hex");
  const ciphertext = packed.subarray(28);
  return decryptBuffer(ciphertext, ivHex, authTagHex);
}

export async function safeUnlinkStorageKey(storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  try {
    const fullPath = resolveSafeUploadPath(getUploadsDir(), storageKey);
    await fs.unlink(fullPath);
  } catch {
    // Already deleted or missing
  }
}

/**
 * Validates, encrypts, and stores attachments for an inbound email.
 * Guarantees ZERO orphan files on disk if an error occurs mid-way (Part 2A).
 */
export async function saveInboundAttachmentsForEmail(params: {
  inboundEmailId: string;
  familyId: string | null;
  attachments: InboundRawAttachment[];
  simulateCrashAtIndex?: number | null;
}): Promise<{
  savedCount: number;
  blockedCount: number;
  blockedNotes: string[];
}> {
  if (!params.attachments || params.attachments.length === 0) {
    return { savedCount: 0, blockedCount: 0, blockedNotes: [] };
  }

  const uploadsDir = getUploadsDir();
  await fs.mkdir(path.join(uploadsDir, "inbound"), { recursive: true });

  const writtenKeys: string[] = [];
  const rowsToInsert: Array<typeof inboundAttachments.$inferInsert> = [];
  const blockedNotes: string[] = [];
  const baseCreatedMs = Date.now();
  let savedCount = 0;
  let blockedCount = 0;

  try {
    for (let idx = 0; idx < params.attachments.length; idx++) {
      const att = params.attachments[idx];
      const itemCreatedAt = new Date(baseCreatedMs + idx);
      const safeName = path.basename(att.filename || `attachment-${idx + 1}`).slice(0, 180);

      // Test hook for half-way crash recovery without orphan files
      if (
        typeof params.simulateCrashAtIndex === "number" &&
        idx === params.simulateCrashAtIndex
      ) {
        throw new Error(`Simulated crash while saving attachment #${idx + 1} (${safeName})`);
      }

      if (idx >= MAX_ATTACHMENTS_PER_EMAIL) {
        const reason = `More than ${MAX_ATTACHMENTS_PER_EMAIL} attachments in one email — "${safeName}" was not saved.`;
        blockedCount++;
        blockedNotes.push(reason);
        rowsToInsert.push({
          inboundEmailId: params.inboundEmailId,
          familyId: params.familyId,
          originalFilename: safeName,
          mimeType: att.mimeType || "application/octet-stream",
          sizeBytes: att.sizeBytes ?? 0,
          status: "blocked",
          blockReason: reason,
          virusScanned: false,
        });
        continue;
      }

      const rawBuffer = Buffer.from(att.contentBase64 || "", "base64");
      const effectiveSize = Math.max(rawBuffer.length, att.sizeBytes ?? 0);

      if (effectiveSize > MAX_DOCUMENT_BYTES) {
        const reason = `"${safeName}" is larger than 10 MB — please ask the parent to send a smaller PDF, JPG or PNG.`;
        blockedCount++;
        blockedNotes.push(reason);
        rowsToInsert.push({
          inboundEmailId: params.inboundEmailId,
          familyId: params.familyId,
          originalFilename: safeName,
          mimeType: att.mimeType || "application/octet-stream",
          sizeBytes: effectiveSize,
          status: "blocked",
          blockReason: reason,
          virusScanned: false,
        });
        continue;
      }

      if (rawBuffer.length === 0) {
        const reason = `"${safeName}" was empty and could not be saved.`;
        blockedCount++;
        blockedNotes.push(reason);
        rowsToInsert.push({
          inboundEmailId: params.inboundEmailId,
          familyId: params.familyId,
          originalFilename: safeName,
          mimeType: att.mimeType || "application/octet-stream",
          sizeBytes: 0,
          status: "blocked",
          blockReason: reason,
          virusScanned: false,
        });
        continue;
      }

      const realMime: AllowedDocumentMime | null = detectRealMimeType(rawBuffer);
      if (!realMime) {
        const reason = classifyDisallowedAttachment(safeName, att.mimeType || "", rawBuffer);
        blockedCount++;
        blockedNotes.push(`${safeName}: ${reason}`);
        rowsToInsert.push({
          inboundEmailId: params.inboundEmailId,
          familyId: params.familyId,
          originalFilename: safeName,
          mimeType: att.mimeType || "application/octet-stream",
          sizeBytes: rawBuffer.length,
          status: "blocked",
          blockReason: reason,
          virusScanned: false,
        });
        continue;
      }

      const storageKey = `inbound/${crypto.randomUUID()}.enc`;
      const fullPath = resolveSafeUploadPath(uploadsDir, storageKey);
      const encrypted = packEncryptedBlob(rawBuffer);
      const sha256 = crypto.createHash("sha256").update(rawBuffer).digest("hex");

      await fs.writeFile(fullPath, encrypted);
      writtenKeys.push(storageKey);
      savedCount++;

      rowsToInsert.push({
        inboundEmailId: params.inboundEmailId,
        familyId: params.familyId,
        originalFilename: safeName,
        mimeType: realMime,
        sizeBytes: rawBuffer.length,
        storageKey,
        sha256,
        status: "unfiled",
        virusScanned: false,
        createdAt: itemCreatedAt,
      });
    }

    if (rowsToInsert.length > 0) {
      await db.insert(inboundAttachments).values(rowsToInsert);
    }

    return { savedCount, blockedCount, blockedNotes };
  } catch (err) {
    // Clean up every encrypted file written during this failed import so zero orphan files remain
    for (const key of writtenKeys) {
      await safeUnlinkStorageKey(key);
    }
    throw err;
  }
}

async function assertCanAccessInboundAttachment(
  attachmentId: string,
  actor: SessionUser,
  requireEdit = false
) {
  if (
    actor.role === "front_office" ||
    actor.role === "marketing" ||
    actor.role === "leadership"
  ) {
    throw new ForbiddenError("Your role cannot view or manage email attachments.");
  }

  const [att] = await db
    .select()
    .from(inboundAttachments)
    .where(eq(inboundAttachments.id, attachmentId))
    .limit(1);
  if (!att) throw new NotFoundError("Attachment not found.");

  const [email] = await db
    .select({
      id: inboundEmails.id,
      status: inboundEmails.status,
      familyId: inboundEmails.familyId,
    })
    .from(inboundEmails)
    .where(eq(inboundEmails.id, att.inboundEmailId))
    .limit(1);
  if (!email) throw new NotFoundError("Parent email not found.");

  const familyId = att.familyId ?? email.familyId;
  const isInEmailsToSort =
    !familyId ||
    email.status === "needs_matching" ||
    email.status === "filtered" ||
    email.status === "failed";

  if (isInEmailsToSort) {
    if (actor.role !== "super_admin" && actor.role !== "head_of_admissions") {
      throw new ForbiddenError(
        "Only Super Admin and Head of Admissions can access attachments in Emails to sort."
      );
    }
    return { att, email, familyId };
  }

  const { permissions } = await evaluateFamilyAccess(familyId, actor);
  if (requireEdit && !permissions.canEdit) {
    throw new ForbiddenError("You can only file or discard attachments on families assigned to you.");
  }
  return { att, email, familyId };
}

export async function getInboundAttachmentFile(
  attachmentId: string,
  actor: SessionUser,
  disposition: "inline" | "attachment" = "inline"
) {
  const { att, familyId } = await assertCanAccessInboundAttachment(attachmentId, actor, false);

  if (att.status === "blocked" || att.status === "deleted" || att.status === "discarded" || !att.storageKey) {
    throw new NotFoundError("Attachment file is no longer available.");
  }

  const fullPath = resolveSafeUploadPath(getUploadsDir(), att.storageKey);
  const packed = await fs.readFile(fullPath);
  const plaintext = unpackEncryptedBlob(packed);

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: disposition === "attachment" ? "inbound_attachment.downloaded" : "inbound_attachment.viewed",
    entityType: "inbound_attachment",
    entityId: att.id,
    afterJson: {
      inboundEmailId: att.inboundEmailId,
      familyId,
      filename: att.originalFilename,
    },
  });

  // Fix 7d: Ensure download filename extension matches the real detected MIME type
  const correctExt =
    att.mimeType === "application/pdf"
      ? ".pdf"
      : att.mimeType === "image/jpeg"
        ? ".jpg"
        : att.mimeType === "image/png"
          ? ".png"
          : "";
  let downloadName = att.originalFilename;
  if (correctExt) {
    const currentExt = path.extname(downloadName).toLowerCase();
    const matchesMime =
      (att.mimeType === "application/pdf" && currentExt === ".pdf") ||
      (att.mimeType === "image/jpeg" && (currentExt === ".jpg" || currentExt === ".jpeg")) ||
      (att.mimeType === "image/png" && currentExt === ".png");
    if (!matchesMime) {
      const stem = currentExt ? downloadName.slice(0, -currentExt.length) : downloadName;
      downloadName = `${stem || "attachment"}${correctExt}`;
    }
  }

  return {
    buffer: plaintext,
    filename: downloadName,
    mimeType: att.mimeType,
  };
}

export async function fileInboundAttachment(
  attachmentId: string,
  params: {
    applicationId: string;
    documentTypeId: string;
    noHealthDisciplinaryConfirmed: boolean;
  },
  actor: SessionUser
) {
  const { att, familyId } = await assertCanAccessInboundAttachment(attachmentId, actor, true);

  if (!familyId) {
    throw new Error("Attach this email to a family before filing its attachments.");
  }
  if (att.status !== "unfiled" || !att.storageKey) {
    throw new Error("Only unfiled attachments can be filed as a document.");
  }
  if (!params.noHealthDisciplinaryConfirmed) {
    throw new Error(
      "You must tick 'No health or disciplinary information' before filing this attachment."
    );
  }
  if (!params.applicationId || !params.documentTypeId) {
    throw new Error("Choose both the child and the document type.");
  }

  const [app] = await db
    .select({ id: applications.id, familyId: applications.familyId })
    .from(applications)
    .where(and(eq(applications.id, params.applicationId), eq(applications.familyId, familyId)))
    .limit(1);
  if (!app) {
    throw new NotFoundError("Selected child application was not found on this family.");
  }

  const fullPath = resolveSafeUploadPath(getUploadsDir(), att.storageKey);
  const packed = await fs.readFile(fullPath);
  const plaintext = unpackEncryptedBlob(packed);

  // Reuses uploadApplicationDocument so versioning, encryption, "To check" ('pending') status,
  // and unique-current-row constraints stay 100% consistent with manual uploads.
  const uploadedDoc = await uploadApplicationDocument({
    familyId,
    applicationId: params.applicationId,
    documentTypeId: params.documentTypeId,
    originalFilename: att.originalFilename,
    buffer: plaintext,
    actor,
  });

  const now = new Date();
  const [updated] = await db
    .update(inboundAttachments)
    .set({
      status: "filed",
      noHealthDisciplinaryConfirmed: true,
      filedDocumentId: uploadedDoc.id,
      filedBy: actor.id,
      filedAt: now,
    })
    .where(eq(inboundAttachments.id, att.id))
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "inbound_attachment.filed",
    entityType: "inbound_attachment",
    entityId: att.id,
    afterJson: {
      familyId,
      applicationId: params.applicationId,
      documentTypeId: params.documentTypeId,
      filedDocumentId: uploadedDoc.id,
      noHealthDisciplinaryConfirmed: true,
    },
  });

  return { attachment: updated, document: uploadedDoc };
}

export async function discardInboundAttachment(
  attachmentId: string,
  actor: SessionUser
) {
  const { att, familyId } = await assertCanAccessInboundAttachment(attachmentId, actor, true);
  if (att.status !== "unfiled") {
    throw new Error("Only unfiled attachments can be discarded.");
  }

  await safeUnlinkStorageKey(att.storageKey);
  const now = new Date();
  const [updated] = await db
    .update(inboundAttachments)
    .set({
      status: "discarded",
      storageKey: null,
      discardedBy: actor.id,
      discardedAt: now,
    })
    .where(eq(inboundAttachments.id, att.id))
    .returning();

  if (familyId) {
    await db.insert(activities).values({
      familyId,
      type: "document",
      direction: "internal",
      summary: `Discarded email attachment: ${att.originalFilename}`,
      createdBy: actor.id,
      createdAt: now,
    });
  }

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "inbound_attachment.discarded",
    entityType: "inbound_attachment",
    entityId: att.id,
    afterJson: { familyId, filename: att.originalFilename },
  });

  return updated;
}

/**
 * Deletes encrypted attachment files for filtered emails whose content is being purged at 30 days.
 */
export async function deleteAttachmentsForEmails(inboundEmailIds: string[]): Promise<number> {
  if (inboundEmailIds.length === 0) return 0;
  const rows = await db
    .select({ id: inboundAttachments.id, storageKey: inboundAttachments.storageKey })
    .from(inboundAttachments)
    .where(
      and(
        inArray(inboundAttachments.inboundEmailId, inboundEmailIds),
        isNull(inboundAttachments.deletedAt)
      )
    );

  const now = new Date();
  for (const r of rows) {
    await safeUnlinkStorageKey(r.storageKey);
    await db
      .update(inboundAttachments)
      .set({ status: "deleted", storageKey: null, deletedAt: now })
      .where(eq(inboundAttachments.id, r.id));
  }
  return rows.length;
}

/**
 * Part 2A lifecycle:
 * - Unfiled attachments >= 60 days old: warn owner (or HoA if unassigned) once.
 * - Unfiled attachments >= 90 days old: delete encrypted file and mark 'deleted'.
 */
export async function processAttachmentLifecycle(now = new Date()): Promise<{
  warned60d: number;
  deleted90d: number;
}> {
  const warnCutoff = new Date(now.getTime() - WARN_UNFILED_DAYS * 24 * 60 * 60 * 1000);
  const deleteCutoff = new Date(now.getTime() - DELETE_UNFILED_DAYS * 24 * 60 * 60 * 1000);

  // 1. Delete >= 90 days old unfiled attachments
  const toDelete = await db
    .select({
      id: inboundAttachments.id,
      storageKey: inboundAttachments.storageKey,
    })
    .from(inboundAttachments)
    .where(
      and(
        eq(inboundAttachments.status, "unfiled"),
        lt(inboundAttachments.createdAt, deleteCutoff)
      )
    );

  for (const att of toDelete) {
    await safeUnlinkStorageKey(att.storageKey);
    await db
      .update(inboundAttachments)
      .set({
        status: "deleted",
        storageKey: null,
        deletedAt: now,
      })
      .where(eq(inboundAttachments.id, att.id));
  }

  // 2. Warn >= 60 days old unfiled attachments (once)
  const toWarn = await db
    .select({
      id: inboundAttachments.id,
      originalFilename: inboundAttachments.originalFilename,
      familyId: inboundAttachments.familyId,
      inboundEmailId: inboundAttachments.inboundEmailId,
    })
    .from(inboundAttachments)
    .where(
      and(
        eq(inboundAttachments.status, "unfiled"),
        isNull(inboundAttachments.warned60dAt),
        lt(inboundAttachments.createdAt, warnCutoff)
      )
    );

  let warned60d = 0;
  if (toWarn.length > 0) {
    const [hoa] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.status, "active"), inArray(users.role, ["head_of_admissions", "super_admin"])))
      .orderBy(asc(users.role))
      .limit(1);

    for (const att of toWarn) {
      let recipientId = hoa?.id ?? null;
      if (att.familyId) {
        const [fam] = await db
          .select({ ownerId: families.ownerId })
          .from(families)
          .where(eq(families.id, att.familyId))
          .limit(1);
        if (fam?.ownerId) recipientId = fam.ownerId;
      }

      if (recipientId) {
        await db
          .insert(inAppAlerts)
          .values({
            recipientRole: "admissions_officer",
            recipientUserId: recipientId,
            kind: "unfiled_attachment_60d",
            familyId: att.familyId,
            message: `Unfiled email attachment "${att.originalFilename}" is 60 days old and will be deleted at 90 days if not filed.`,
            dedupeKey: `att_60d:${att.id}`,
          })
          .onConflictDoNothing();
      }

      await db
        .update(inboundAttachments)
        .set({ warned60dAt: now })
        .where(eq(inboundAttachments.id, att.id));
      warned60d++;
    }
  }

  return { warned60d, deleted90d: toDelete.length };
}
