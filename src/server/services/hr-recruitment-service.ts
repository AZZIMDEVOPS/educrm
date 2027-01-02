import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  hrCandidateDocuments,
  hrCandidates,
  hrJobApplications,
  leadTransferHistory,
  users,
} from "@/db/schema";
import {
  HR_APPLICATION_STATUSES,
  HR_DOC_TYPES,
  type HrApplicationStatus,
  type HrDocType,
  type HrDocumentView,
  type HrRecruitmentOverviewData,
  type HrStaffApplicationView,
  type HrTalentPoolView,
  type TransferHistoryEntry,
} from "@/lib/leads-constants";
import { normalisePhone } from "@/lib/format";
import type { UserRole } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { decryptBuffer, encryptBuffer } from "@/server/crypto/file-crypto";
import { assertSafeUploadedFile } from "@/server/security/file-guard";
import { logAudit } from "./audit-service";
import { getUploadsDir, resolveSafeUploadPath } from "./document-service";
import { ForbiddenError, NotFoundError } from "./family-service";

export class HrRecruitmentError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "HrRecruitmentError";
    this.statusCode = statusCode;
  }
}

/** Confidential recruitment records & CVs: authorised HR users and administrators ONLY. */
const HR_RECRUITMENT_VIEW_ROLES: ReadonlySet<UserRole> = new Set([
  "hr_officer",
  "super_admin",
  "head_of_admissions",
]);

const HR_RECRUITMENT_EDIT_ROLES: ReadonlySet<UserRole> = new Set([
  "hr_officer",
  "super_admin",
]);

export function canAccessHrRecruitment(role: UserRole): boolean {
  return HR_RECRUITMENT_VIEW_ROLES.has(role);
}

export function canEditHrRecruitment(role: UserRole): boolean {
  return HR_RECRUITMENT_EDIT_ROLES.has(role);
}

export const MAX_HR_DOC_BYTES = 10 * 1024 * 1024; // 10 MB

export function detectAllowedHrMime(buffer: Buffer, fallbackFilename = ""): string | null {
  if (buffer.length < 4) return null;
  // PDF: %PDF-
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return "application/pdf";
  }
  // DOCX (ZIP): PK\x03\x04
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    const low = fallbackFilename.toLowerCase();
    if (low.endsWith(".docx") || low.endsWith(".doc")) {
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    }
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }
  // Legacy DOC (OLE): D0 CF 11 E0
  if (buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    return "application/msword";
  }
  // JPEG
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png";
  }
  return null;
}

function cleanEmail(raw?: string | null): string | null {
  const s = (raw ?? "").trim().toLowerCase();
  return s && s.includes("@") ? s.slice(0, 180) : null;
}

async function generateCandidateCode(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `MEC-CAN-${year}-`;
  const [last] = await db
    .select({ code: hrCandidates.candidateCode })
    .from(hrCandidates)
    .where(ilike(hrCandidates.candidateCode, `${prefix}%`))
    .orderBy(desc(hrCandidates.candidateCode))
    .limit(1);
  let next = 1;
  if (last?.code) {
    const n = Number.parseInt(last.code.slice(prefix.length), 10);
    if (Number.isFinite(n) && n >= 1) next = n + 1;
  }
  return `${prefix}${String(next).padStart(4, "0")}`;
}

async function generateJobAppCode(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `HR-APP-${year}-`;
  const [last] = await db
    .select({ code: hrJobApplications.applicationCode })
    .from(hrJobApplications)
    .where(ilike(hrJobApplications.applicationCode, `${prefix}%`))
    .orderBy(desc(hrJobApplications.applicationCode))
    .limit(1);
  let next = 1;
  if (last?.code) {
    const n = Number.parseInt(last.code.slice(prefix.length), 10);
    if (Number.isFinite(n) && n >= 1) next = n + 1;
  }
  return `${prefix}${String(next).padStart(4, "0")}`;
}

export async function storeHrCandidateDocument(params: {
  candidateId: string;
  jobApplicationId?: string | null;
  docType?: HrDocType;
  originalFilename: string;
  buffer: Buffer;
  uploadedBy?: string | null;
}): Promise<HrDocumentView> {
  if (params.buffer.length === 0 || params.buffer.length > MAX_HR_DOC_BYTES) {
    throw new HrRecruitmentError("Document must be between 1 byte and 10 MB.", 400);
  }
  const mimeType = detectAllowedHrMime(params.buffer, params.originalFilename);
  if (!mimeType) {
    throw new HrRecruitmentError(
      "Unsupported file format. Upload a PDF, DOCX, DOC, JPG, or PNG file.",
      400
    );
  }
  try {
    assertSafeUploadedFile(params.originalFilename, params.buffer, mimeType);
  } catch (err) {
    throw new HrRecruitmentError(
      err instanceof Error ? err.message : "File rejected by security scanner.",
      400
    );
  }

  const uploadsDir = getUploadsDir();
  const relPath = `hr-docs/${crypto.randomUUID()}.enc`;
  const fullPath = resolveSafeUploadPath(uploadsDir, relPath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });

  const enc = encryptBuffer(params.buffer);
  await fs.writeFile(fullPath, enc.ciphertext);

  const safeName =
    params.originalFilename.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 180) || "document.pdf";
  const docType: HrDocType = (HR_DOC_TYPES as readonly string[]).includes(params.docType ?? "")
    ? (params.docType as HrDocType)
    : "cv";

  const [row] = await db
    .insert(hrCandidateDocuments)
    .values({
      candidateId: params.candidateId,
      jobApplicationId: params.jobApplicationId ?? null,
      docType,
      originalFilename: safeName,
      mimeType,
      sizeBytes: params.buffer.length,
      storagePath: relPath,
      encryptionIv: enc.ivHex,
      encryptionAuthTag: enc.authTagHex,
      uploadedBy: params.uploadedBy ?? null,
    })
    .returning();

  return {
    id: row.id,
    candidateId: row.candidateId,
    jobApplicationId: row.jobApplicationId,
    docType: row.docType as HrDocType,
    originalFilename: row.originalFilename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function readHrCandidateDocument(
  docId: string,
  actor: SessionUser
): Promise<{ buffer: Buffer; filename: string; mimeType: string }> {
  if (!canAccessHrRecruitment(actor.role)) {
    throw new ForbiddenError(
      "Confidential candidate documents are accessible only to authorised HR users and administrators."
    );
  }

  const [row] = await db
    .select()
    .from(hrCandidateDocuments)
    .where(eq(hrCandidateDocuments.id, docId))
    .limit(1);

  if (!row) throw new NotFoundError("Candidate document not found.");

  const fullPath = resolveSafeUploadPath(getUploadsDir(), row.storagePath);
  let ciphertext: Buffer;
  try {
    ciphertext = await fs.readFile(fullPath);
  } catch {
    throw new NotFoundError("Encrypted document file could not be located on storage.");
  }

  const buffer = decryptBuffer(ciphertext, row.encryptionIv, row.encryptionAuthTag);

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "hr_document.downloaded",
    entityType: "hr_candidate_document",
    entityId: row.id,
    afterJson: { candidateId: row.candidateId, filename: row.originalFilename },
  });

  return {
    buffer,
    filename: row.originalFilename,
    mimeType: row.mimeType,
  };
}

export interface UpsertHrCandidateInput {
  fullName: string;
  email?: string | null;
  phone?: string | null;
  highestQualification?: string | null;
  specialisation?: string | null;
  departmentInterest?: string | null;
  yearsExperience?: string | null;
  tscNumber?: string | null;
  summary?: string | null;
  inTalentPool?: boolean;
  source?: string;
  sourceWebsiteLeadId?: string | null;
  internalNotes?: string | null;
  assignedTo?: string | null;
}

/**
 * Finds an existing candidate by email or normalised phone so Talent Pool & Job Applications
 * ALWAYS share one unified candidate profile without duplicates.
 */
export async function upsertHrCandidate(
  input: UpsertHrCandidateInput
): Promise<{ id: string; candidateCode: string; existed: boolean }> {
  const fullName = input.fullName.trim().slice(0, 160);
  if (fullName.length < 2) {
    throw new HrRecruitmentError("Enter the candidate's full name.");
  }
  const email = cleanEmail(input.email);
  const rawPhone = (input.phone ?? "").trim().slice(0, 40) || null;
  const phoneNormalised = rawPhone ? normalisePhone(rawPhone) : null;

  const conds = [];
  if (email) conds.push(sql`lower(${hrCandidates.email}) = ${email}`);
  if (phoneNormalised) conds.push(eq(hrCandidates.phoneNormalised, phoneNormalised));

  let existing: typeof hrCandidates.$inferSelect | undefined;
  if (conds.length > 0) {
    [existing] = await db
      .select()
      .from(hrCandidates)
      .where(or(...conds))
      .limit(1);
  }

  const now = new Date();
  if (existing) {
    await db
      .update(hrCandidates)
      .set({
        fullName: fullName || existing.fullName,
        email: email ?? existing.email,
        phone: rawPhone ?? existing.phone,
        phoneNormalised: phoneNormalised ?? existing.phoneNormalised,
        highestQualification:
          input.highestQualification?.trim() || existing.highestQualification,
        specialisation: input.specialisation?.trim() || existing.specialisation,
        departmentInterest: input.departmentInterest?.trim() || existing.departmentInterest,
        yearsExperience: input.yearsExperience?.trim() || existing.yearsExperience,
        tscNumber: input.tscNumber?.trim() || existing.tscNumber,
        summary: input.summary?.trim() || existing.summary,
        inTalentPool: existing.inTalentPool || Boolean(input.inTalentPool),
        sourceWebsiteLeadId: existing.sourceWebsiteLeadId ?? input.sourceWebsiteLeadId ?? null,
        updatedAt: now,
      })
      .where(eq(hrCandidates.id, existing.id));

    return { id: existing.id, candidateCode: existing.candidateCode, existed: true };
  }

  const candidateCode = await generateCandidateCode();
  const [created] = await db
    .insert(hrCandidates)
    .values({
      candidateCode,
      fullName,
      email,
      phone: rawPhone,
      phoneNormalised,
      highestQualification: (input.highestQualification ?? "").trim().slice(0, 160),
      specialisation: (input.specialisation ?? "").trim().slice(0, 160),
      departmentInterest: (input.departmentInterest ?? "").trim().slice(0, 120),
      yearsExperience: (input.yearsExperience ?? "").trim().slice(0, 80),
      tscNumber: input.tscNumber?.trim().slice(0, 60) || null,
      summary: (input.summary ?? "").trim().slice(0, 2000),
      inTalentPool: Boolean(input.inTalentPool),
      source: (input.source ?? "Website").trim().slice(0, 120),
      sourceWebsiteLeadId: input.sourceWebsiteLeadId ?? null,
      internalNotes: (input.internalNotes ?? "").trim().slice(0, 2000),
      assignedTo: input.assignedTo ?? null,
    })
    .returning({ id: hrCandidates.id, candidateCode: hrCandidates.candidateCode });

  return { id: created.id, candidateCode: created.candidateCode, existed: false };
}

export async function createHrStaffApplication(params: {
  candidate: UpsertHrCandidateInput;
  jobPosition: string;
  department?: string;
  internalNotes?: string;
  assignedTo?: string | null;
  sourceWebsiteLeadId?: string | null;
  documents?: Array<{ originalFilename: string; buffer: Buffer; docType?: HrDocType }>;
  actor?: SessionUser | null;
}): Promise<{ candidateId: string; applicationId: string; applicationCode: string }> {
  const jobPosition = params.jobPosition.trim().slice(0, 160);
  if (!jobPosition) {
    throw new HrRecruitmentError("Specify the job position.");
  }

  const cand = await upsertHrCandidate({
    ...params.candidate,
    sourceWebsiteLeadId: params.sourceWebsiteLeadId ?? params.candidate.sourceWebsiteLeadId,
  });

  // Prevent duplicate application for the exact same candidate + job position
  const [dupApp] = await db
    .select()
    .from(hrJobApplications)
    .where(
      and(
        eq(hrJobApplications.candidateId, cand.id),
        sql`lower(${hrJobApplications.jobPosition}) = ${jobPosition.toLowerCase()}`
      )
    )
    .limit(1);

  if (dupApp) {
    if (params.documents?.length) {
      for (const doc of params.documents) {
        await storeHrCandidateDocument({
          candidateId: cand.id,
          jobApplicationId: dupApp.id,
          docType: doc.docType ?? "cv",
          originalFilename: doc.originalFilename,
          buffer: doc.buffer,
          uploadedBy: params.actor?.id ?? null,
        });
      }
    }
    return {
      candidateId: cand.id,
      applicationId: dupApp.id,
      applicationCode: dupApp.applicationCode,
    };
  }

  // Default assignment to active HR Officer if unassigned
  let assignedTo = params.assignedTo ?? null;
  if (!assignedTo) {
    const [hrUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, "hr_officer"), eq(users.status, "active")))
      .limit(1);
    assignedTo = hrUser?.id ?? null;
  }

  const applicationCode = await generateJobAppCode();
  const [app] = await db
    .insert(hrJobApplications)
    .values({
      applicationCode,
      candidateId: cand.id,
      jobPosition,
      department: (params.department ?? params.candidate.departmentInterest ?? "Academic").trim().slice(0, 120) || "Academic",
      status: "New Application",
      assignedTo,
      internalNotes: (params.internalNotes ?? "").trim().slice(0, 2000),
      sourceWebsiteLeadId: params.sourceWebsiteLeadId ?? null,
    })
    .returning();

  if (params.documents?.length) {
    for (const doc of params.documents) {
      await storeHrCandidateDocument({
        candidateId: cand.id,
        jobApplicationId: app.id,
        docType: doc.docType ?? "cv",
        originalFilename: doc.originalFilename,
        buffer: doc.buffer,
        uploadedBy: params.actor?.id ?? null,
      });
    }
  }

  if (params.actor) {
    await logAudit({
      userId: params.actor.id,
      userEmail: params.actor.email,
      userRole: params.actor.role,
      action: "hr_application.created",
      entityType: "hr_job_application",
      entityId: app.id,
      afterJson: { applicationCode, candidateId: cand.id, jobPosition },
    });
  }

  return {
    candidateId: cand.id,
    applicationId: app.id,
    applicationCode,
  };
}

export async function linkTalentPoolCandidateToJob(
  candidateId: string,
  params: { jobPosition: string; department?: string; internalNotes?: string },
  actor: SessionUser
): Promise<{ applicationId: string; applicationCode: string; candidateId: string }> {
  if (!canEditHrRecruitment(actor.role)) {
    throw new ForbiddenError("Only authorised HR staff can link Talent Pool candidates to job applications.");
  }

  const [cand] = await db
    .select()
    .from(hrCandidates)
    .where(eq(hrCandidates.id, candidateId))
    .limit(1);
  if (!cand) throw new NotFoundError("Talent pool candidate not found.");

  const jobPosition = params.jobPosition.trim().slice(0, 160);
  if (!jobPosition) {
    throw new HrRecruitmentError("Enter the target job position.");
  }

  const [existing] = await db
    .select({ id: hrJobApplications.id, applicationCode: hrJobApplications.applicationCode })
    .from(hrJobApplications)
    .where(
      and(
        eq(hrJobApplications.candidateId, candidateId),
        sql`lower(${hrJobApplications.jobPosition}) = ${jobPosition.toLowerCase()}`
      )
    )
    .limit(1);

  if (existing) {
    throw new HrRecruitmentError(
      `This candidate is already linked to "${jobPosition}" (${existing.applicationCode}).`,
      409
    );
  }

  const applicationCode = await generateJobAppCode();
  const [created] = await db
    .insert(hrJobApplications)
    .values({
      applicationCode,
      candidateId,
      jobPosition,
      department: (params.department ?? cand.departmentInterest ?? "Academic").trim() || "Academic",
      status: "New Application",
      assignedTo: actor.id,
      internalNotes: (params.internalNotes ?? `Linked from Talent Pool (${cand.candidateCode})`).trim().slice(0, 2000),
      sourceWebsiteLeadId: cand.sourceWebsiteLeadId,
    })
    .returning();

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "hr_talent_pool.linked_to_job",
    entityType: "hr_job_application",
    entityId: created.id,
    afterJson: { candidateId, candidateCode: cand.candidateCode, applicationCode, jobPosition },
  });

  return { applicationId: created.id, applicationCode, candidateId };
}

async function loadDocumentsByCandidate(
  candidateIds: string[]
): Promise<Map<string, HrDocumentView[]>> {
  const map = new Map<string, HrDocumentView[]>();
  if (candidateIds.length === 0) return map;

  const rows = await db
    .select()
    .from(hrCandidateDocuments)
    .where(inArray(hrCandidateDocuments.candidateId, candidateIds))
    .orderBy(desc(hrCandidateDocuments.createdAt));

  for (const r of rows) {
    const arr = map.get(r.candidateId) ?? [];
    arr.push({
      id: r.id,
      candidateId: r.candidateId,
      jobApplicationId: r.jobApplicationId,
      docType: r.docType as HrDocType,
      originalFilename: r.originalFilename,
      mimeType: r.mimeType,
      sizeBytes: r.sizeBytes,
      createdAt: r.createdAt.toISOString(),
    });
    map.set(r.candidateId, arr);
  }
  return map;
}

export async function getHrStaffApplications(
  actor: SessionUser,
  filters?: { status?: string; department?: string; assignedTo?: string; q?: string }
): Promise<{
  applications: HrStaffApplicationView[];
  canEdit: boolean;
  staff: Array<{ id: string; name: string; role: string }>;
  departments: string[];
}> {
  if (!canAccessHrRecruitment(actor.role)) {
    throw new ForbiddenError("Staff recruitment records are restricted to HR and Administrators.");
  }

  const [rows, staffRows] = await Promise.all([
    db
      .select({
        app: hrJobApplications,
        cand: hrCandidates,
      })
      .from(hrJobApplications)
      .innerJoin(hrCandidates, eq(hrJobApplications.candidateId, hrCandidates.id))
      .orderBy(desc(hrJobApplications.appliedAt))
      .limit(400),
    db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(
        and(
          eq(users.status, "active"),
          inArray(users.role, ["hr_officer", "super_admin", "head_of_admissions"])
        )
      )
      .orderBy(asc(users.name)),
  ]);

  const userMap = new Map(staffRows.map((u) => [u.id, u.name]));
  const docMap = await loadDocumentsByCandidate([...new Set(rows.map((r) => r.cand.id))]);
  const departments = [...new Set(rows.map((r) => r.app.department).filter(Boolean))].sort();

  const q = (filters?.q ?? "").trim().toLowerCase();
  const filtered = rows.filter(({ app, cand }) => {
    if (filters?.status && filters.status !== "all" && app.status !== filters.status) return false;
    if (filters?.department && filters.department !== "all" && app.department !== filters.department) {
      return false;
    }
    if (filters?.assignedTo && filters.assignedTo !== "all") {
      if (filters.assignedTo === "unassigned" && app.assignedTo) return false;
      if (filters.assignedTo !== "unassigned" && app.assignedTo !== filters.assignedTo) return false;
    }
    if (q) {
      const hay = [
        app.applicationCode,
        cand.candidateCode,
        cand.fullName,
        cand.email ?? "",
        cand.phone ?? "",
        app.jobPosition,
        app.department,
        cand.highestQualification,
        cand.specialisation,
        cand.yearsExperience,
        cand.tscNumber ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const applications: HrStaffApplicationView[] = filtered.map(({ app, cand }) => ({
    id: app.id,
    applicationCode: app.applicationCode,
    candidateId: cand.id,
    candidateCode: cand.candidateCode,
    fullName: cand.fullName,
    email: cand.email,
    phone: cand.phone,
    highestQualification: cand.highestQualification,
    specialisation: cand.specialisation,
    yearsExperience: cand.yearsExperience,
    tscNumber: cand.tscNumber,
    summary: cand.summary,
    jobPosition: app.jobPosition,
    department: app.department,
    status: (HR_APPLICATION_STATUSES as readonly string[]).includes(app.status)
      ? (app.status as HrApplicationStatus)
      : "New Application",
    assignedTo: app.assignedTo,
    assignedToName: app.assignedTo ? userMap.get(app.assignedTo) ?? null : null,
    internalNotes: app.internalNotes,
    source: cand.source,
    sourceWebsiteLeadId: app.sourceWebsiteLeadId ?? cand.sourceWebsiteLeadId,
    appliedAt: app.appliedAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    documents: docMap.get(cand.id) ?? [],
  }));

  return {
    applications,
    canEdit: canEditHrRecruitment(actor.role),
    staff: staffRows,
    departments,
  };
}

export async function updateHrStaffApplication(
  id: string,
  patch: {
    status?: HrApplicationStatus;
    assignedTo?: string | null;
    internalNotes?: string;
    jobPosition?: string;
    department?: string;
  },
  actor: SessionUser
): Promise<{ id: string; status: HrApplicationStatus }> {
  if (!canEditHrRecruitment(actor.role)) {
    throw new ForbiddenError("Only authorised HR staff can update staff application records.");
  }

  const [existing] = await db
    .select()
    .from(hrJobApplications)
    .where(eq(hrJobApplications.id, id))
    .limit(1);
  if (!existing) throw new NotFoundError("Staff application not found.");

  const nextStatus = patch.status ?? (existing.status as HrApplicationStatus);
  await db
    .update(hrJobApplications)
    .set({
      status: nextStatus,
      assignedTo: patch.assignedTo !== undefined ? patch.assignedTo : existing.assignedTo,
      internalNotes:
        patch.internalNotes !== undefined
          ? patch.internalNotes.trim().slice(0, 2000)
          : existing.internalNotes,
      jobPosition: patch.jobPosition?.trim() || existing.jobPosition,
      department: patch.department?.trim() || existing.department,
      updatedAt: new Date(),
    })
    .where(eq(hrJobApplications.id, id));

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "hr_application.updated",
    entityType: "hr_job_application",
    entityId: id,
    afterJson: { applicationCode: existing.applicationCode, status: nextStatus },
  });

  return { id, status: nextStatus };
}

export async function getHrTalentPool(
  actor: SessionUser,
  filters?: {
    qualification?: string;
    specialisation?: string;
    experience?: string;
    q?: string;
  }
): Promise<{
  candidates: HrTalentPoolView[];
  canEdit: boolean;
  staff: Array<{ id: string; name: string; role: string }>;
  qualifications: string[];
  specialisations: string[];
  experiences: string[];
}> {
  if (!canAccessHrRecruitment(actor.role)) {
    throw new ForbiddenError("Talent Pool records are restricted to HR and Administrators.");
  }

  const [candRows, appRows, staffRows] = await Promise.all([
    db
      .select()
      .from(hrCandidates)
      .where(eq(hrCandidates.inTalentPool, true))
      .orderBy(desc(hrCandidates.createdAt))
      .limit(400),
    db.select().from(hrJobApplications).orderBy(desc(hrJobApplications.appliedAt)),
    db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(
        and(
          eq(users.status, "active"),
          inArray(users.role, ["hr_officer", "super_admin", "head_of_admissions"])
        )
      )
      .orderBy(asc(users.name)),
  ]);

  const userMap = new Map(staffRows.map((u) => [u.id, u.name]));
  const docMap = await loadDocumentsByCandidate(candRows.map((c) => c.id));
  const linkedMap = new Map<string, HrTalentPoolView["linkedApplications"]>();
  for (const a of appRows) {
    const arr = linkedMap.get(a.candidateId) ?? [];
    arr.push({
      id: a.id,
      applicationCode: a.applicationCode,
      jobPosition: a.jobPosition,
      department: a.department,
      status: a.status as HrApplicationStatus,
      appliedAt: a.appliedAt.toISOString(),
    });
    linkedMap.set(a.candidateId, arr);
  }

  const qualifications = [
    ...new Set(candRows.map((c) => c.highestQualification).filter(Boolean)),
  ].sort();
  const specialisations = [
    ...new Set(candRows.map((c) => c.specialisation || c.departmentInterest).filter(Boolean)),
  ].sort();
  const experiences = [...new Set(candRows.map((c) => c.yearsExperience).filter(Boolean))].sort();

  const q = (filters?.q ?? "").trim().toLowerCase();
  const filtered = candRows.filter((c) => {
    if (
      filters?.qualification &&
      filters.qualification !== "all" &&
      c.highestQualification.toLowerCase() !== filters.qualification.toLowerCase()
    ) {
      return false;
    }
    if (filters?.specialisation && filters.specialisation !== "all") {
      const sp = (c.specialisation || c.departmentInterest).toLowerCase();
      if (!sp.includes(filters.specialisation.toLowerCase())) return false;
    }
    if (
      filters?.experience &&
      filters.experience !== "all" &&
      c.yearsExperience.toLowerCase() !== filters.experience.toLowerCase()
    ) {
      return false;
    }
    if (q) {
      const hay = [
        c.candidateCode,
        c.fullName,
        c.email ?? "",
        c.phone ?? "",
        c.highestQualification,
        c.specialisation,
        c.departmentInterest,
        c.yearsExperience,
        c.tscNumber ?? "",
        c.summary,
        c.internalNotes,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const candidates: HrTalentPoolView[] = filtered.map((c) => ({
    id: c.id,
    candidateCode: c.candidateCode,
    fullName: c.fullName,
    email: c.email,
    phone: c.phone,
    highestQualification: c.highestQualification,
    specialisation: c.specialisation || c.departmentInterest,
    departmentInterest: c.departmentInterest,
    yearsExperience: c.yearsExperience,
    tscNumber: c.tscNumber,
    summary: c.summary,
    source: c.source,
    sourceWebsiteLeadId: c.sourceWebsiteLeadId,
    internalNotes: c.internalNotes,
    assignedTo: c.assignedTo,
    assignedToName: c.assignedTo ? userMap.get(c.assignedTo) ?? null : null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    documents: docMap.get(c.id) ?? [],
    linkedApplications: linkedMap.get(c.id) ?? [],
  }));

  return {
    candidates,
    canEdit: canEditHrRecruitment(actor.role),
    staff: staffRows,
    qualifications,
    specialisations,
    experiences,
  };
}

export async function updateHrTalentPoolCandidate(
  candidateId: string,
  patch: {
    highestQualification?: string;
    specialisation?: string;
    departmentInterest?: string;
    yearsExperience?: string;
    tscNumber?: string | null;
    internalNotes?: string;
    assignedTo?: string | null;
  },
  actor: SessionUser
): Promise<{ id: string }> {
  if (!canEditHrRecruitment(actor.role)) {
    throw new ForbiddenError("Only authorised HR staff can edit Talent Pool candidate profiles.");
  }

  const [existing] = await db
    .select()
    .from(hrCandidates)
    .where(eq(hrCandidates.id, candidateId))
    .limit(1);
  if (!existing) throw new NotFoundError("Candidate not found.");

  await db
    .update(hrCandidates)
    .set({
      highestQualification:
        patch.highestQualification !== undefined
          ? patch.highestQualification.trim().slice(0, 160)
          : existing.highestQualification,
      specialisation:
        patch.specialisation !== undefined
          ? patch.specialisation.trim().slice(0, 160)
          : existing.specialisation,
      departmentInterest:
        patch.departmentInterest !== undefined
          ? patch.departmentInterest.trim().slice(0, 120)
          : existing.departmentInterest,
      yearsExperience:
        patch.yearsExperience !== undefined
          ? patch.yearsExperience.trim().slice(0, 80)
          : existing.yearsExperience,
      tscNumber:
        patch.tscNumber !== undefined
          ? patch.tscNumber?.trim().slice(0, 60) || null
          : existing.tscNumber,
      internalNotes:
        patch.internalNotes !== undefined
          ? patch.internalNotes.trim().slice(0, 2000)
          : existing.internalNotes,
      assignedTo: patch.assignedTo !== undefined ? patch.assignedTo : existing.assignedTo,
      updatedAt: new Date(),
    })
    .where(eq(hrCandidates.id, candidateId));

  return { id: candidateId };
}

export async function getHrRecruitmentOverview(
  actor: SessionUser
): Promise<HrRecruitmentOverviewData> {
  if (!canAccessHrRecruitment(actor.role)) {
    throw new ForbiddenError("Recruitment Overview is restricted to HR and Administrators.");
  }

  const appsResult = await getHrStaffApplications(actor);
  const poolResult = await getHrTalentPool(actor);
  const docCountRows = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(hrCandidateDocuments);
  const transferRows = await db
    .select()
    .from(leadTransferHistory)
    .where(
      inArray(leadTransferHistory.destination, ["hr_staff_applications", "hr_talent_pool"])
    )
    .orderBy(desc(leadTransferHistory.createdAt))
    .limit(20);

  const byStatus = HR_APPLICATION_STATUSES.map((status) => ({
    status,
    count: appsResult.applications.filter((a) => a.status === status).length,
  }));

  const deptMap = new Map<string, number>();
  for (const a of appsResult.applications) {
    deptMap.set(a.department, (deptMap.get(a.department) ?? 0) + 1);
  }
  const byDepartment = Array.from(deptMap.entries())
    .map(([department, count]) => ({ department, count }))
    .sort((a, b) => b.count - a.count);

  const websiteSourcedIds = new Set<string>();
  for (const a of appsResult.applications) {
    if (a.sourceWebsiteLeadId) websiteSourcedIds.add(a.sourceWebsiteLeadId);
  }
  for (const c of poolResult.candidates) {
    if (c.sourceWebsiteLeadId) websiteSourcedIds.add(c.sourceWebsiteLeadId);
  }

  const recentTransfers: TransferHistoryEntry[] = transferRows.map((h) => ({
    id: h.id,
    leadSource: h.leadSource,
    leadId: h.leadId,
    destination: h.destination,
    destinationRecordId: h.destinationRecordId,
    destinationReference: h.destinationReference,
    status: h.status,
    errorMessage: h.errorMessage,
    performedByName: h.performedByName,
    notes: h.notes,
    createdAt: h.createdAt.toISOString(),
  }));

  return {
    totalApplications: appsResult.applications.length,
    talentPoolCount: poolResult.candidates.length,
    websiteSourcedCount: websiteSourcedIds.size,
    documentsStored: docCountRows[0]?.n ?? 0,
    byStatus,
    byDepartment,
    recentApplications: appsResult.applications.slice(0, 8),
    recentTalentPool: poolResult.candidates.slice(0, 8),
    recentTransfers,
  };
}
