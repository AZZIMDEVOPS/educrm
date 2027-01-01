import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  channelLeads,
  grades,
  guardians,
  intakes,
  leadTransferHistory,
  sections,
  sources,
} from "@/db/schema";
import {
  CHANNEL_CONFIGS,
  CHANNEL_TYPE_TO_SLUG,
  type ChannelLeadType,
  type ChannelLeadView,
  type ChannelLeadsSummary,
  type ChannelSlug,
} from "@/lib/channel-leads-constants";
import { pickCurrentDefaultIntake } from "@/lib/current-intake";
import { formatDateTimeNairobi, normalisePhone } from "@/lib/format";
import type { UserRole } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { createEnquiry, type EnquiryChannel } from "./enquiry-service";
import { ForbiddenError, NotFoundError } from "./family-service";

export class ChannelLeadError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "ChannelLeadError";
    this.statusCode = statusCode;
  }
}

const VIEW_ROLES: ReadonlySet<UserRole> = new Set([
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
  "marketing",
  "leadership",
  "front_office",
]);

const INPUT_ROLES: ReadonlySet<UserRole> = new Set([
  "admissions_officer",
  "marketing",
  "front_office",
]);

export function canViewChannelLeads(role: UserRole): boolean {
  return VIEW_ROLES.has(role);
}

export function canInputChannelLeads(role: UserRole): boolean {
  return INPUT_ROLES.has(role);
}

function mapToEnquiryChannel(channelType: ChannelLeadType): EnquiryChannel {
  switch (channelType) {
    case "activation":
      return "open_day";
    case "billboard":
      return "other_manual";
    case "qr_promo":
      return "qr_code";
    case "walk_in":
      return "walk_in";
    case "admissions_call":
      return "telephone";
    case "influencer":
      return "referral";
    case "mass_media":
      return "other_manual";
  }
}

function buildSourceLabel(channelType: ChannelLeadType, sourceDetail: string): string {
  const detail = sourceDetail.trim();
  switch (channelType) {
    case "activation":
      return detail ? `Activation — ${detail}` : "Activation";
    case "billboard":
      return detail ? `Billboard — ${detail}` : "Billboard";
    case "qr_promo":
      return detail ? `QR Code / Promo — ${detail}` : "QR Code / Promo";
    case "walk_in":
      return detail ? `Walk-in — ${detail}` : "Walk-in";
    case "admissions_call":
      return detail ? `Admissions Call — ${detail}` : "Admissions Contact Call";
    case "influencer":
      return detail ? `Influencer — ${detail}` : "Influencer Referral";
    case "mass_media":
      return detail ? `Mass Media — ${detail}` : "Mass Media (TV / Radio)";
  }
}

async function generateChannelLeadCode(channelType: ChannelLeadType): Promise<string> {
  const slug = CHANNEL_TYPE_TO_SLUG[channelType];
  const prefixCode = CHANNEL_CONFIGS[slug].codePrefix;
  const year = new Date().getFullYear();
  const prefix = `${prefixCode}-${year}-`;

  const [last] = await db
    .select({ code: channelLeads.leadCode })
    .from(channelLeads)
    .where(ilike(channelLeads.leadCode, `${prefix}%`))
    .orderBy(desc(channelLeads.leadCode))
    .limit(1);

  let next = 1;
  if (last?.code) {
    const parsed = Number.parseInt(last.code.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed >= 1) next = parsed + 1;
  }
  return `${prefix}${String(next).padStart(4, "0")}`;
}

function cleanEmail(raw?: string | null): string | null {
  const trimmed = (raw ?? "").trim().toLowerCase();
  return trimmed && trimmed.includes("@") ? trimmed.slice(0, 180) : null;
}

async function resolveSectionGradeIntake(params: {
  sectionId?: string | null;
  sectionHint?: string | null;
  gradeId?: string | null;
  intakeId?: string | null;
}) {
  const [sectionRows, gradeRows, intakeRows] = await Promise.all([
    db
      .select({ id: sections.id, slug: sections.slug, name: sections.name })
      .from(sections)
      .where(eq(sections.isActive, true))
      .orderBy(asc(sections.sortOrder)),
    db
      .select({
        id: grades.id,
        name: grades.name,
        sectionId: grades.sectionId,
      })
      .from(grades)
      .where(eq(grades.isActive, true))
      .orderBy(asc(grades.sortOrder)),
    db
      .select({
        id: intakes.id,
        name: intakes.name,
        curriculum: intakes.curriculum,
        year: intakes.year,
        term: intakes.term,
        isDefault: intakes.isDefault,
      })
      .from(intakes)
      .where(eq(intakes.isActive, true))
      .orderBy(asc(intakes.curriculum), asc(intakes.year), asc(intakes.term)),
  ]);

  let chosenGrade = params.gradeId
    ? gradeRows.find((g) => g.id === params.gradeId) ?? null
    : null;
  let chosenSection = chosenGrade
    ? sectionRows.find((s) => s.id === chosenGrade!.sectionId) ?? null
    : params.sectionId
      ? sectionRows.find((s) => s.id === params.sectionId) ?? null
      : null;

  const isCambridgeHint =
    (params.sectionHint ?? "").toLowerCase().includes("cambridge") ||
    (chosenGrade?.name.toLowerCase().includes("cambridge") ?? false);

  if (!chosenGrade && isCambridgeHint) {
    chosenGrade =
      gradeRows.find((g) => g.name.toLowerCase().startsWith("cambridge")) ?? null;
    if (chosenGrade) {
      chosenSection = sectionRows.find((s) => s.id === chosenGrade!.sectionId) ?? chosenSection;
    }
  }

  if (!chosenGrade && chosenSection) {
    chosenGrade = gradeRows.find((g) => g.sectionId === chosenSection!.id) ?? null;
  }

  if (!chosenGrade) {
    chosenGrade = gradeRows[0] ?? null;
    if (chosenGrade) {
      chosenSection = sectionRows.find((s) => s.id === chosenGrade!.sectionId) ?? null;
    }
  }

  const isCambridge =
    isCambridgeHint || (chosenGrade?.name.toLowerCase().includes("cambridge") ?? false);

  let chosenIntake = params.intakeId
    ? intakeRows.find((i) => i.id === params.intakeId) ?? null
    : null;
  if (!chosenIntake) {
    chosenIntake =
      pickCurrentDefaultIntake(intakeRows, new Date(), isCambridge ? "cambridge" : "cbc") ??
      intakeRows[0] ??
      null;
  }

  const displaySectionName = isCambridge
    ? "Cambridge International (Year 1 - Year 6)"
    : chosenSection?.name ?? params.sectionHint ?? "Primary";

  return {
    sectionId: chosenSection?.id ?? null,
    sectionName: displaySectionName,
    gradeId: chosenGrade?.id ?? null,
    gradeName: chosenGrade?.name ?? null,
    intakeId: chosenIntake?.id ?? null,
    intakeName: chosenIntake?.name ?? null,
    isCambridge,
  };
}

export interface CaptureChannelLeadInput {
  channelType: ChannelLeadType;
  parentName: string;
  phone: string;
  email?: string | null;
  childName?: string | null;
  sectionId?: string | null;
  sectionHint?: string | null;
  gradeId?: string | null;
  intakeId?: string | null;
  sourceDetail?: string | null;
  handledByName?: string | null;
  capturedAt?: string | null;
  notes?: string | null;
}

export async function captureChannelLead(
  input: CaptureChannelLeadInput,
  actor: SessionUser
): Promise<{
  id: string;
  leadCode: string;
  status: string;
  familyId: string | null;
  applicationId: string | null;
  applicationReference: string | null;
}> {
  if (!canInputChannelLeads(actor.role)) {
    throw new ForbiddenError(
      "Only Admissions Liaison, Communications/ICT, and Front Office staff can record channel leads."
    );
  }

  const parentName = input.parentName.trim().slice(0, 160);
  if (parentName.length < 2) {
    throw new ChannelLeadError("Enter the parent or guardian's full name.");
  }

  const rawPhone = input.phone.trim().slice(0, 40);
  const phoneNormalised = normalisePhone(rawPhone);
  if (!phoneNormalised) {
    throw new ChannelLeadError(
      "Enter a valid Kenyan or international phone number (e.g. 0702 090 213)."
    );
  }

  const email = cleanEmail(input.email);
  const childName = input.childName?.trim().slice(0, 120) || null;
  const sourceDetail = (input.sourceDetail ?? "").trim().slice(0, 180);
  const handledByName = (input.handledByName ?? "").trim().slice(0, 120) || actor.name;
  const notes = (input.notes ?? "").trim().slice(0, 2000);

  // Always stamp authoritative system date & time at the exact moment of input
  const capturedAt = new Date();

  const resolved = await resolveSectionGradeIntake({
    sectionId: input.sectionId,
    sectionHint: input.sectionHint,
    gradeId: input.gradeId,
    intakeId: input.intakeId,
  });

  // Duplicate family detection by normalised phone or email
  let duplicateFamilyId: string | null = null;
  const gConds = [eq(guardians.phonePrimary, phoneNormalised)];
  if (email) gConds.push(sql`lower(${guardians.email}) = ${email}`);
  const [existingGuardian] = await db
    .select({ familyId: guardians.familyId })
    .from(guardians)
    .where(or(...gConds))
    .limit(1);
  if (existingGuardian) duplicateFamilyId = existingGuardian.familyId;

  const leadCode = await generateChannelLeadCode(input.channelType);

  // Persist lead FIRST so data is never lost
  const [inserted] = await db
    .insert(channelLeads)
    .values({
      leadCode,
      channelType: input.channelType,
      capturedAt,
      parentName,
      phone: rawPhone,
      phoneNormalised,
      email,
      childName,
      sectionId: resolved.sectionId,
      sectionName: resolved.sectionName,
      gradeId: resolved.gradeId,
      gradeName: resolved.gradeName,
      intakeId: resolved.intakeId,
      intakeName: resolved.intakeName,
      sourceDetail,
      handledByName,
      notes,
      status: "Pending Sync",
      duplicateFamilyId,
      createdBy: actor.id,
    })
    .returning();

  const synced = await pushChannelLeadToInquiries(inserted.id, actor);
  return {
    id: inserted.id,
    leadCode: inserted.leadCode,
    status: synced.status,
    familyId: synced.familyId,
    applicationId: synced.applicationId,
    applicationReference: synced.applicationReference,
  };
}

export async function pushChannelLeadToInquiries(
  leadId: string,
  actor: SessionUser
): Promise<{
  status: string;
  familyId: string | null;
  applicationId: string | null;
  applicationReference: string | null;
  error: string | null;
}> {
  const [lead] = await db
    .select()
    .from(channelLeads)
    .where(eq(channelLeads.id, leadId))
    .limit(1);
  if (!lead) throw new NotFoundError("Lead record not found.");

  if (lead.applicationId) {
    return {
      status: lead.status,
      familyId: lead.familyId,
      applicationId: lead.applicationId,
      applicationReference: lead.applicationReference,
      error: null,
    };
  }

  const now = new Date();
  const channelType = lead.channelType as ChannelLeadType;
  const enquiryChannel = mapToEnquiryChannel(channelType);
  const sourceLabel = buildSourceLabel(channelType, lead.sourceDetail);

  try {
    if (!lead.gradeId || !lead.intakeId) {
      throw new Error("Missing school grade or intake configuration.");
    }

    const childDisplay =
      lead.childName?.trim() ||
      `${lead.parentName.split(/\s+/)[0] ?? "Prospective"}'s Child (TBC)`;

    const formattedWhen = formatDateTimeNairobi(lead.capturedAt);
    const fullNote = [
      `Captured via ${sourceLabel} (${lead.leadCode})`,
      `Date & Time: ${formattedWhen}`,
      lead.sectionName ? `Interested Section: ${lead.sectionName}` : null,
      lead.gradeName ? `Interested Grade: ${lead.gradeName}` : null,
      lead.handledByName ? `Handled by: ${lead.handledByName}` : null,
      lead.notes ? `Details: ${lead.notes}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    const created = await createEnquiry(
      {
        channel: enquiryChannel,
        phone: lead.phoneNormalised || lead.phone,
        guardianName: lead.parentName,
        guardianEmail: lead.email ?? undefined,
        childName: childDisplay,
        gradeId: lead.gradeId,
        intakeId: lead.intakeId,
        notes: fullNote,
        whoTookCall: channelType === "admissions_call" ? (lead.handledByName ?? actor.name) : undefined,
        sourceLabelOverride: sourceLabel,
        admissionsServiceConsent: true,
        marketingConsent: false,
        attachToFamilyId: lead.duplicateFamilyId ?? undefined,
      },
      actor
    );

    if ((lead.sectionName ?? "").toLowerCase().includes("cambridge") || (lead.gradeName ?? "").toLowerCase().includes("cambridge")) {
      await db
        .update(applications)
        .set({ curriculum: "bic", updatedAt: now })
        .where(eq(applications.id, created.applicationId));
    }

    await db.insert(activities).values({
      familyId: created.familyId,
      applicationId: created.applicationId,
      type: channelType === "admissions_call" ? "call" : channelType === "walk_in" ? "visit" : "note",
      direction: "inbound",
      summary: `${sourceLabel} — ${formattedWhen}`,
      body: fullNote,
      createdBy: actor.id,
    });

    await db
      .update(channelLeads)
      .set({
        status: "Pushed to Inquiries",
        syncError: null,
        familyId: created.familyId,
        applicationId: created.applicationId,
        applicationReference: created.reference,
        updatedAt: now,
      })
      .where(eq(channelLeads.id, lead.id));

    await db.insert(leadTransferHistory).values({
      leadSource: "channel_lead",
      leadId: lead.id,
      destination: "inquiries",
      destinationRecordId: created.applicationId,
      destinationReference: created.reference,
      status: "succeeded",
      performedBy: actor.id,
      performedByName: actor.name,
      notes: `${sourceLabel} pushed to Inquiries (${created.reference})`,
    });

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "channel_lead.pushed_to_inquiries",
      entityType: "channel_lead",
      entityId: lead.id,
      afterJson: {
        leadCode: lead.leadCode,
        channelType,
        applicationId: created.applicationId,
        reference: created.reference,
      },
    });

    return {
      status: "Pushed to Inquiries",
      familyId: created.familyId,
      applicationId: created.applicationId,
      applicationReference: created.reference,
      error: null,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not sync to Inquiries.";
    await db
      .update(channelLeads)
      .set({
        status: "Pending Sync",
        syncError: msg.slice(0, 500),
        updatedAt: now,
      })
      .where(eq(channelLeads.id, lead.id));

    await db.insert(leadTransferHistory).values({
      leadSource: "channel_lead",
      leadId: lead.id,
      destination: "inquiries",
      status: "failed",
      errorMessage: msg.slice(0, 500),
      performedBy: actor.id,
      performedByName: actor.name,
      notes: "Retained securely in Lead Capture; retry available.",
    });

    return {
      status: "Pending Sync",
      familyId: null,
      applicationId: null,
      applicationReference: null,
      error: msg,
    };
  }
}

export async function updateChannelLead(
  id: string,
  patch: {
    parentName?: string;
    phone?: string;
    email?: string | null;
    childName?: string | null;
    sectionId?: string | null;
    sectionHint?: string | null;
    gradeId?: string | null;
    sourceDetail?: string;
    handledByName?: string | null;
    capturedAt?: string | null;
    notes?: string;
  },
  actor: SessionUser
): Promise<{ id: string }> {
  if (!canInputChannelLeads(actor.role)) {
    throw new ForbiddenError("You do not have permission to edit lead records.");
  }

  const [existing] = await db
    .select()
    .from(channelLeads)
    .where(eq(channelLeads.id, id))
    .limit(1);
  if (!existing) throw new NotFoundError("Lead record not found.");

  const nextPhone = patch.phone?.trim() || existing.phone;
  const nextPhoneNorm = normalisePhone(nextPhone);
  if (!nextPhoneNorm) {
    throw new ChannelLeadError("Enter a valid phone number.");
  }
  const nextEmail = patch.email !== undefined ? cleanEmail(patch.email) : existing.email;
  const validCaptured = existing.capturedAt;

  let nextSectionId = existing.sectionId;
  let nextSectionName = existing.sectionName;
  let nextGradeId = existing.gradeId;
  let nextGradeName = existing.gradeName;

  if (patch.gradeId !== undefined || patch.sectionId !== undefined || patch.sectionHint !== undefined) {
    const res = await resolveSectionGradeIntake({
      sectionId: patch.sectionId ?? existing.sectionId,
      sectionHint: patch.sectionHint,
      gradeId: patch.gradeId ?? undefined,
      intakeId: existing.intakeId,
    });
    nextSectionId = res.sectionId;
    nextSectionName = res.sectionName;
    nextGradeId = res.gradeId;
    nextGradeName = res.gradeName;
  }

  const now = new Date();
  await db
    .update(channelLeads)
    .set({
      parentName: patch.parentName?.trim() || existing.parentName,
      phone: nextPhone,
      phoneNormalised: nextPhoneNorm,
      email: nextEmail,
      childName: patch.childName !== undefined ? patch.childName?.trim() || null : existing.childName,
      sectionId: nextSectionId,
      sectionName: nextSectionName,
      gradeId: nextGradeId,
      gradeName: nextGradeName,
      sourceDetail: patch.sourceDetail !== undefined ? patch.sourceDetail.trim().slice(0, 180) : existing.sourceDetail,
      handledByName:
        patch.handledByName !== undefined ? patch.handledByName?.trim() || null : existing.handledByName,
      capturedAt: validCaptured,
      notes: patch.notes !== undefined ? patch.notes.trim().slice(0, 2000) : existing.notes,
      updatedAt: now,
    })
    .where(eq(channelLeads.id, id));

  // Keep linked Inquiry updated as well
  if (existing.familyId && existing.applicationId) {
    await db
      .update(applications)
      .set({
        sectionId: nextSectionId,
        gradeId: nextGradeId,
        updatedAt: now,
      })
      .where(eq(applications.id, existing.applicationId));

    await db.insert(activities).values({
      familyId: existing.familyId,
      applicationId: existing.applicationId,
      type: existing.channelType === "admissions_call" ? "call" : "note",
      direction: "internal",
      summary: `Updated ${existing.leadCode} details`,
      body: [
        `Date & Time: ${formatDateTimeNairobi(validCaptured)}`,
        nextSectionName ? `Section: ${nextSectionName}` : null,
        nextGradeName ? `Grade: ${nextGradeName}` : null,
        patch.notes !== undefined ? `Notes: ${patch.notes}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      createdBy: actor.id,
    });
  }

  return { id };
}

/**
 * Auto-logs incoming public QR Code / Promo submissions from `/api/public/enquire/submit`
 * into `channel_leads` so QR Codes & Promos captures both online scans and staff entries.
 */
export async function recordQrChannelLeadFromPublic(params: {
  parentName: string;
  phone: string;
  email?: string | null;
  childName?: string | null;
  gradeLabel?: string | null;
  qrOrPromoCode: string;
  reference: string;
  notes?: string;
}): Promise<void> {
  try {
    const leadCode = await generateChannelLeadCode("qr_promo");
    const phoneNorm = normalisePhone(params.phone);
    await db.insert(channelLeads).values({
      leadCode,
      channelType: "qr_promo",
      capturedAt: new Date(),
      parentName: params.parentName.trim().slice(0, 160),
      phone: params.phone.trim().slice(0, 40),
      phoneNormalised: phoneNorm,
      email: cleanEmail(params.email),
      childName: params.childName?.trim().slice(0, 120) || null,
      gradeName: params.gradeLabel?.trim().slice(0, 120) || null,
      sourceDetail: params.qrOrPromoCode.trim().slice(0, 180),
      handledByName: "Public QR Scan / Promo",
      notes: (params.notes ?? "").trim().slice(0, 2000),
      status: "Pushed to Inquiries",
      applicationReference: params.reference,
    });
  } catch (err) {
    console.error("Non-fatal recordQrChannelLeadFromPublic error:", err);
  }
}

export async function getChannelLeadsDashboard(
  actor: SessionUser,
  channelSlug: ChannelSlug,
  filters?: { q?: string; section?: string; status?: string }
): Promise<{
  channel: ChannelSlug;
  summary: ChannelLeadsSummary;
  leads: ChannelLeadView[];
  canInput: boolean;
  canConvertToApplication: boolean;
  meta: {
    sections: Array<{ id: string; slug: string; name: string }>;
    grades: Array<{ id: string; name: string; sectionId: string; sectionName: string }>;
    intakes: Array<{
      id: string;
      name: string;
      curriculum: string;
      year: number;
      term: number;
      isDefault: boolean;
    }>;
    qrPlacements: Array<{ id: string; code: string; name: string }>;
  };
}> {
  if (!canViewChannelLeads(actor.role)) {
    throw new ForbiddenError("You do not have access to this Lead Capture channel.");
  }

  const config = CHANNEL_CONFIGS[channelSlug];

  const [rows, sectionRows, gradeRows, intakeRows, qrRows] = await Promise.all([
    db
      .select({
        lead: channelLeads,
        appStage: applications.stage,
      })
      .from(channelLeads)
      .leftJoin(applications, eq(channelLeads.applicationId, applications.id))
      .where(eq(channelLeads.channelType, config.type))
      .orderBy(desc(channelLeads.capturedAt))
      .limit(500),
    db
      .select({ id: sections.id, slug: sections.slug, name: sections.name })
      .from(sections)
      .where(eq(sections.isActive, true))
      .orderBy(asc(sections.sortOrder)),
    db
      .select({
        id: grades.id,
        name: grades.name,
        sectionId: grades.sectionId,
        sectionName: sections.name,
      })
      .from(grades)
      .innerJoin(sections, eq(grades.sectionId, sections.id))
      .where(and(eq(grades.isActive, true), eq(sections.isActive, true)))
      .orderBy(asc(sections.sortOrder), asc(grades.sortOrder)),
    db
      .select({
        id: intakes.id,
        name: intakes.name,
        curriculum: intakes.curriculum,
        year: intakes.year,
        term: intakes.term,
        isDefault: intakes.isDefault,
      })
      .from(intakes)
      .where(eq(intakes.isActive, true))
      .orderBy(asc(intakes.curriculum), asc(intakes.year), asc(intakes.term)),
    db
      .select({ id: sources.id, code: sources.shortCode, name: sources.name })
      .from(sources)
      .where(and(eq(sources.channel, "qr_code"), eq(sources.isActive, true)))
      .orderBy(asc(sources.name))
      .limit(100),
  ]);

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const appStages = new Set([
    "application_started",
    "application_complete",
    "interview_or_assessment",
    "offer_issued",
    "accepted",
    "enrolled",
  ]);

  const summary: ChannelLeadsSummary = {
    total: rows.length,
    pushedToInquiries: rows.filter((r) => r.lead.status === "Pushed to Inquiries").length,
    convertedToApplications: rows.filter((r) => r.appStage && appStages.has(r.appStage)).length,
    pendingSync: rows.filter((r) => r.lead.status === "Pending Sync").length,
    todayCount: rows.filter((r) => r.lead.capturedAt.toISOString().startsWith(todayPrefix)).length,
  };

  const q = (filters?.q ?? "").trim().toLowerCase();
  const filtered = rows.filter(({ lead }) => {
    if (filters?.status && filters.status !== "all" && lead.status !== filters.status) {
      return false;
    }
    if (filters?.section && filters.section !== "all") {
      if (filters.section === "cambridge") {
        if (!(lead.sectionName ?? "").toLowerCase().includes("cambridge")) return false;
      } else if (lead.sectionId !== filters.section) {
        return false;
      }
    }
    if (q) {
      const hay = [
        lead.leadCode,
        lead.parentName,
        lead.phone,
        lead.email ?? "",
        lead.childName ?? "",
        lead.sectionName ?? "",
        lead.gradeName ?? "",
        lead.sourceDetail,
        lead.handledByName ?? "",
        lead.notes,
        lead.applicationReference ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const leads: ChannelLeadView[] = filtered.map(({ lead, appStage }) => ({
    id: lead.id,
    leadCode: lead.leadCode,
    channelType: lead.channelType as ChannelLeadType,
    capturedAt: lead.capturedAt.toISOString(),
    parentName: lead.parentName,
    phone: lead.phone,
    email: lead.email,
    childName: lead.childName,
    sectionId: lead.sectionId,
    sectionName: lead.sectionName,
    gradeId: lead.gradeId,
    gradeName: lead.gradeName,
    intakeId: lead.intakeId,
    intakeName: lead.intakeName,
    sourceDetail: lead.sourceDetail,
    handledByName: lead.handledByName,
    notes: lead.notes,
    status: lead.status,
    syncError: lead.syncError,
    familyId: lead.familyId,
    applicationId: lead.applicationId,
    applicationReference: lead.applicationReference,
    applicationStage: appStage ?? null,
    duplicateFamilyId: lead.duplicateFamilyId,
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
  }));

  return {
    channel: channelSlug,
    summary,
    leads,
    canInput: canInputChannelLeads(actor.role),
    canConvertToApplication: actor.role === "admissions_officer",
    meta: {
      sections: sectionRows,
      grades: gradeRows,
      intakes: intakeRows,
      qrPlacements: qrRows.map((q) => ({
        id: q.id,
        code: q.code ?? "QR",
        name: q.name,
      })),
    },
  };
}
