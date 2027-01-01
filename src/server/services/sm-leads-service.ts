import crypto from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applicationForms,
  applications,
  families,
  grades,
  guardians,
  intakes,
  leadTransferHistory,
  sections,
  smLeads,
  socialConnections,
  socialItems,
  users,
} from "@/db/schema";
import {
  SM_LEAD_STATUSES,
  SM_PLATFORM_LABELS,
  SM_PLATFORMS,
  type SmLeadStatus,
  type SmLeadView,
  type SmLeadsSummary,
  type SmPlatform,
  type TransferHistoryEntry,
} from "@/lib/leads-constants";
import { pickCurrentDefaultIntake } from "@/lib/current-intake";
import { normalisePhone } from "@/lib/format";
import type { UserRole } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { createEnquiry } from "./enquiry-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import { MOI_SOCIAL_CHANNELS } from "./school-media-feed";

export class SmLeadValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "SmLeadValidationError";
    this.statusCode = statusCode;
  }
}

const SM_VIEW_ROLES: ReadonlySet<UserRole> = new Set([
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
  "marketing",
  "leadership",
]);

const SM_MANAGE_ROLES: ReadonlySet<UserRole> = new Set([
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
  "marketing",
]);

export function canViewSmLeads(role: UserRole): boolean {
  return SM_VIEW_ROLES.has(role);
}

export function canManageSmLeads(role: UserRole): boolean {
  return SM_MANAGE_ROLES.has(role);
}

function normalisePlatform(raw: string | null | undefined): SmPlatform {
  const low = (raw ?? "").trim().toLowerCase();
  if (low === "fb" || low.includes("facebook") || low.includes("meta")) return "facebook";
  if (low === "ig" || low.includes("instagram")) return "instagram";
  if (low.includes("tiktok") || low === "tt") return "tiktok";
  if (low.includes("linkedin") || low === "li") return "linkedin";
  if (low.includes("youtube") || low === "yt") return "youtube";
  if (low.includes("whatsapp") || low === "wa") return "whatsapp";
  if ((SM_PLATFORMS as readonly string[]).includes(low)) return low as SmPlatform;
  return "other";
}

function normaliseEmail(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (!trimmed || !trimmed.includes("@")) return null;
  return trimmed.slice(0, 180);
}

async function generateSmLeadCode(): Promise<string> {
  const year = new Date().getFullYear();
  const prefix = `SML-${year}-`;
  const [last] = await db
    .select({ code: smLeads.leadCode })
    .from(smLeads)
    .where(ilike(smLeads.leadCode, `${prefix}%`))
    .orderBy(desc(smLeads.leadCode))
    .limit(1);

  let nextNum = 1;
  if (last?.code) {
    const parsed = Number.parseInt(last.code.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed >= 1) nextNum = parsed + 1;
  }
  const suffix = String(nextNum).padStart(4, "0");
  return `${prefix}${suffix}`;
}

async function matchGradeAndIntake(interestedClass?: string | null): Promise<{
  gradeId: string | null;
  gradeName: string | null;
  intakeId: string | null;
}> {
  const [gradeRows, intakeRows] = await Promise.all([
    db
      .select({ id: grades.id, name: grades.name })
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
      .orderBy(asc(intakes.year), asc(intakes.term)),
  ]);

  const q = (interestedClass ?? "").trim().toLowerCase();
  let matched = gradeRows.find((g) => g.name.toLowerCase() === q) ?? null;
  if (!matched && q) {
    matched =
      gradeRows.find(
        (g) => g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase())
      ) ?? null;
  }
  const isCambridge =
    q.includes("cambridge") ||
    q.includes("year ") ||
    q.includes("british") ||
    (matched?.name.toLowerCase().includes("cambridge") ?? false);

  const defaultIntake = pickCurrentDefaultIntake(
    intakeRows,
    new Date(),
    isCambridge ? "cambridge" : "cbc"
  );

  return {
    gradeId: matched?.id ?? null,
    gradeName: matched?.name ?? null,
    intakeId: defaultIntake?.id ?? null,
  };
}

async function detectSmDuplicate(params: {
  platform: SmPlatform;
  externalId?: string | null;
  phoneNormalised: string | null;
  email: string | null;
}): Promise<{ duplicateOfLeadId: string | null; duplicateFamilyId: string | null }> {
  let duplicateOfLeadId: string | null = null;
  let duplicateFamilyId: string | null = null;

  if (params.externalId) {
    const [byExt] = await db
      .select({ id: smLeads.id })
      .from(smLeads)
      .where(and(eq(smLeads.platform, params.platform), eq(smLeads.externalId, params.externalId)))
      .limit(1);
    if (byExt) duplicateOfLeadId = byExt.id;
  }

  if (!duplicateOfLeadId && (params.phoneNormalised || params.email)) {
    const conds = [];
    if (params.phoneNormalised) conds.push(eq(smLeads.phoneNormalised, params.phoneNormalised));
    if (params.email) conds.push(sql`lower(${smLeads.email}) = ${params.email}`);
    const [existingLead] = await db
      .select({ id: smLeads.id })
      .from(smLeads)
      .where(and(or(...conds), ne(smLeads.status, "Rejected")))
      .orderBy(desc(smLeads.receivedAt))
      .limit(1);
    if (existingLead) duplicateOfLeadId = existingLead.id;
  }

  if (params.phoneNormalised || params.email) {
    const gConds = [];
    if (params.phoneNormalised) gConds.push(eq(guardians.phonePrimary, params.phoneNormalised));
    if (params.email) gConds.push(sql`lower(${guardians.email}) = ${params.email}`);
    const [existingGuardian] = await db
      .select({ familyId: guardians.familyId })
      .from(guardians)
      .where(or(...gConds))
      .limit(1);
    if (existingGuardian) duplicateFamilyId = existingGuardian.familyId;
  }

  return { duplicateOfLeadId, duplicateFamilyId };
}

export interface CaptureSmLeadInput {
  platform: string;
  campaignOrAccount?: string | null;
  externalId?: string | null;
  receivedAt?: Date | string | null;
  fullName: string;
  phone?: string | null;
  email?: string | null;
  interestedClass?: string | null;
  gradeId?: string | null;
  intakeId?: string | null;
  enquiryMessage?: string | null;
  sourceUrl?: string | null;
  assignedTo?: string | null;
  socialItemId?: string | null;
  rawPayload?: Record<string, unknown>;
}

export async function captureSmLead(
  input: CaptureSmLeadInput,
  actor?: SessionUser | null
): Promise<{ id: string; leadCode: string; status: SmLeadStatus; isDuplicate: boolean }> {
  const platform = normalisePlatform(input.platform);
  const fullName = input.fullName.trim().slice(0, 160);
  if (fullName.length < 2) {
    throw new SmLeadValidationError("Enter the lead's full name.");
  }

  const rawPhone = (input.phone ?? "").trim().slice(0, 40) || null;
  const phoneNormalised = rawPhone ? normalisePhone(rawPhone) : null;
  const email = normaliseEmail(input.email);
  const externalId = input.externalId?.trim().slice(0, 180) || null;

  // Idempotent return if exact (platform, externalId) already ingested
  if (externalId) {
    const [exact] = await db
      .select({ id: smLeads.id, leadCode: smLeads.leadCode, status: smLeads.status })
      .from(smLeads)
      .where(and(eq(smLeads.platform, platform), eq(smLeads.externalId, externalId)))
      .limit(1);
    if (exact) {
      return {
        id: exact.id,
        leadCode: exact.leadCode,
        status: exact.status as SmLeadStatus,
        isDuplicate: true,
      };
    }
  }

  const dup = await detectSmDuplicate({ platform, externalId, phoneNormalised, email });
  const matched = await matchGradeAndIntake(input.interestedClass);
  const defaultAccount =
    MOI_SOCIAL_CHANNELS.find((c) => c.id === platform)?.handle ??
    SM_PLATFORM_LABELS[platform];

  const leadCode = await generateSmLeadCode();
  const initialStatus: SmLeadStatus = dup.duplicateOfLeadId ? "Duplicate" : "New";

  const receivedDate = input.receivedAt ? new Date(input.receivedAt) : new Date();
  const validReceived = Number.isFinite(receivedDate.getTime()) ? receivedDate : new Date();

  const [created] = await db
    .insert(smLeads)
    .values({
      leadCode,
      socialItemId: input.socialItemId ?? null,
      platform,
      campaignOrAccount: (input.campaignOrAccount ?? "").trim().slice(0, 180) || defaultAccount,
      externalId,
      receivedAt: validReceived,
      fullName,
      phone: rawPhone,
      phoneNormalised,
      email,
      interestedClass:
        (input.interestedClass ?? "").trim().slice(0, 120) || matched.gradeName || null,
      gradeId: input.gradeId ?? matched.gradeId,
      intakeId: input.intakeId ?? matched.intakeId,
      enquiryMessage: (input.enquiryMessage ?? "").trim().slice(0, 2000),
      sourceUrl: input.sourceUrl?.trim().slice(0, 600) || null,
      status: initialStatus,
      assignedTo: input.assignedTo ?? actor?.id ?? null,
      duplicateOfLeadId: dup.duplicateOfLeadId,
      duplicateFamilyId: dup.duplicateFamilyId,
      rawPayload: input.rawPayload ?? {},
    })
    .returning({ id: smLeads.id, leadCode: smLeads.leadCode, status: smLeads.status });

  if (actor) {
    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "sm_lead.created",
      entityType: "sm_lead",
      entityId: created.id,
      afterJson: { leadCode: created.leadCode, platform, status: created.status },
    });
  }

  return {
    id: created.id,
    leadCode: created.leadCode,
    status: created.status as SmLeadStatus,
    isDuplicate: Boolean(dup.duplicateOfLeadId),
  };
}

/**
 * Mirrors any newly pulled items from the existing `social_items` table (connected Meta/TikTok/YouTube accounts)
 * into `sm_leads` so all connected social accounts appear centrally in SM Leads.
 */
export async function syncExistingSocialItemsToSmLeads(): Promise<number> {
  const existingMirrored = await db
    .select({ socialItemId: smLeads.socialItemId })
    .from(smLeads)
    .where(sql`${smLeads.socialItemId} IS NOT NULL`);
  const seen = new Set(existingMirrored.map((r) => r.socialItemId).filter(Boolean));

  const items = await db
    .select()
    .from(socialItems)
    .where(inArray(socialItems.status, ["needs_review", "in_pipeline"]))
    .orderBy(desc(socialItems.occurredAt))
    .limit(100);

  let created = 0;
  for (const item of items) {
    if (seen.has(item.id)) continue;
    const detected = (item.detected ?? {}) as {
      phone?: string;
      email?: string;
      gradeId?: string;
      gradeName?: string;
      childName?: string;
    };
    const [conn] = await db
      .select({ pageName: socialConnections.pageName })
      .from(socialConnections)
      .where(eq(socialConnections.platform, item.platform))
      .limit(1);

    await captureSmLead({
      platform: item.platform,
      campaignOrAccount: conn?.pageName || `${item.platform} (${item.kind})`,
      externalId: item.externalId,
      receivedAt: item.occurredAt,
      fullName: item.authorName?.trim() || `${item.platform} User`,
      phone: detected.phone ?? null,
      email: detected.email ?? null,
      interestedClass: detected.gradeName ?? null,
      gradeId: detected.gradeId ?? null,
      enquiryMessage: item.bodyText ?? "",
      sourceUrl: item.permalink ?? null,
      socialItemId: item.id,
      rawPayload: {
        kind: item.kind,
        score: item.score,
        decision: item.decision,
        postText: item.postText,
      },
    });
    created++;
  }
  return created;
}

export async function getSmLeadsDashboard(
  actor: SessionUser,
  filters?: {
    status?: string;
    platform?: string;
    assignedTo?: string;
    q?: string;
  }
): Promise<{
  summary: SmLeadsSummary;
  leads: SmLeadView[];
  canManage: boolean;
  connectedAccounts: Array<{
    platform: string;
    name: string;
    handle: string;
    url: string;
    connected: boolean;
    lastSuccessAt: string | null;
  }>;
  meta: {
    grades: Array<{ id: string; name: string; sectionName: string }>;
    intakes: Array<{ id: string; name: string; curriculum: string; year: number; term: number; isDefault: boolean }>;
    staff: Array<{ id: string; name: string; role: string }>;
  };
}> {
  if (!canViewSmLeads(actor.role)) {
    throw new ForbiddenError("You do not have access to SM Leads.");
  }

  try {
    await syncExistingSocialItemsToSmLeads();
  } catch {
    // Non-fatal if social_items has no rows or sync fails
  }

  const [allRows, historyRows, userRows, gradeRows, intakeRows, connRows] = await Promise.all([
    db.select().from(smLeads).orderBy(desc(smLeads.receivedAt)).limit(500),
    db
      .select()
      .from(leadTransferHistory)
      .where(eq(leadTransferHistory.leadSource, "sm_lead"))
      .orderBy(desc(leadTransferHistory.createdAt))
      .limit(500),
    db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(eq(users.status, "active"))
      .orderBy(asc(users.name)),
    db
      .select({ id: grades.id, name: grades.name, sectionName: sections.name })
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
    db.select().from(socialConnections),
  ]);

  const userMap = new Map(userRows.map((u) => [u.id, u.name]));
  const historyMap = new Map<string, TransferHistoryEntry[]>();
  for (const h of historyRows) {
    const arr = historyMap.get(h.leadId) ?? [];
    arr.push({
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
    });
    historyMap.set(h.leadId, arr);
  }

  const summary: SmLeadsSummary = {
    total: allRows.length,
    newLeads: allRows.filter((r) => r.status === "New").length,
    unreviewed: allRows.filter(
      (r) => !r.reviewedAt && r.status !== "Transferred" && r.status !== "Duplicate" && r.status !== "Rejected"
    ).length,
    qualified: allRows.filter((r) => r.status === "Qualified").length,
    transferred: allRows.filter((r) => r.status === "Transferred").length,
    duplicates: allRows.filter((r) => r.status === "Duplicate").length,
  };

  const q = (filters?.q ?? "").trim().toLowerCase();
  const filtered = allRows.filter((r) => {
    if (filters?.status && filters.status !== "all") {
      if (filters.status === "unreviewed") {
        if (r.reviewedAt || r.status === "Transferred" || r.status === "Duplicate" || r.status === "Rejected") {
          return false;
        }
      } else if (r.status !== filters.status) {
        return false;
      }
    }
    if (filters?.platform && filters.platform !== "all" && r.platform !== filters.platform) {
      return false;
    }
    if (filters?.assignedTo && filters.assignedTo !== "all") {
      if (filters.assignedTo === "unassigned" && r.assignedTo) return false;
      if (filters.assignedTo !== "unassigned" && r.assignedTo !== filters.assignedTo) return false;
    }
    if (q) {
      const hay = [
        r.leadCode,
        r.fullName,
        r.phone ?? "",
        r.email ?? "",
        r.platform,
        r.campaignOrAccount,
        r.interestedClass ?? "",
        r.enquiryMessage,
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const leads: SmLeadView[] = filtered.map((r) => ({
    id: r.id,
    leadCode: r.leadCode,
    platform: normalisePlatform(r.platform),
    campaignOrAccount: r.campaignOrAccount,
    receivedAt: r.receivedAt.toISOString(),
    fullName: r.fullName,
    phone: r.phone,
    email: r.email,
    interestedClass: r.interestedClass,
    gradeId: r.gradeId,
    intakeId: r.intakeId,
    enquiryMessage: r.enquiryMessage,
    sourceUrl: r.sourceUrl,
    status: (SM_LEAD_STATUSES as readonly string[]).includes(r.status)
      ? (r.status as SmLeadStatus)
      : "New",
    assignedTo: r.assignedTo,
    assignedToName: r.assignedTo ? userMap.get(r.assignedTo) ?? null : null,
    reviewedBy: r.reviewedBy,
    reviewedByName: r.reviewedBy ? userMap.get(r.reviewedBy) ?? null : null,
    reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
    reviewNotes: r.reviewNotes,
    duplicateOfLeadId: r.duplicateOfLeadId,
    duplicateFamilyId: r.duplicateFamilyId,
    transferredDestination:
      r.transferredDestination === "inquiries" || r.transferredDestination === "applications"
        ? r.transferredDestination
        : null,
    transferredFamilyId: r.transferredFamilyId,
    transferredApplicationId: r.transferredApplicationId,
    transferredByName: r.transferredBy ? userMap.get(r.transferredBy) ?? null : null,
    transferredAt: r.transferredAt ? r.transferredAt.toISOString() : null,
    history: historyMap.get(r.id) ?? [],
  }));

  const connMap = new Map(connRows.map((c) => [c.platform, c]));
  const connectedAccounts = MOI_SOCIAL_CHANNELS.filter((c) => c.id !== "website").map((ch) => {
    const c = connMap.get(ch.id);
    return {
      platform: ch.id,
      name: ch.name,
      handle: c?.pageName || ch.handle,
      url: ch.url,
      connected: Boolean(c?.enabled),
      lastSuccessAt: c?.lastSuccessAt ? c.lastSuccessAt.toISOString() : null,
    };
  });

  return {
    summary,
    leads,
    canManage: canManageSmLeads(actor.role),
    connectedAccounts,
    meta: {
      grades: gradeRows,
      intakes: intakeRows,
      staff: userRows.filter((u) => u.role !== "hr_officer"),
    },
  };
}

export async function reviewSmLead(
  id: string,
  patch: {
    markReviewed?: boolean;
    status?: SmLeadStatus;
    assignedTo?: string | null;
    fullName?: string;
    phone?: string | null;
    email?: string | null;
    interestedClass?: string | null;
    gradeId?: string | null;
    intakeId?: string | null;
    reviewNotes?: string;
  },
  actor: SessionUser
): Promise<{ id: string; status: SmLeadStatus; reviewedAt: string | null }> {
  if (!canManageSmLeads(actor.role)) {
    throw new ForbiddenError("You do not have permission to review or edit SM Leads.");
  }

  const [existing] = await db.select().from(smLeads).where(eq(smLeads.id, id)).limit(1);
  if (!existing) throw new NotFoundError("Social media lead not found.");

  if (existing.status === "Transferred" && patch.status && patch.status !== "Transferred") {
    throw new SmLeadValidationError(
      "Transferred leads preserve their transferred status and cannot be reverted.",
      409
    );
  }

  if (patch.status === "Transferred") {
    throw new SmLeadValidationError(
      "Use the Transfer Lead action to move a reviewed lead into Inquiries or Applications."
    );
  }

  const now = new Date();
  let nextStatus = (patch.status ?? existing.status) as SmLeadStatus;
  let nextReviewedAt = existing.reviewedAt;
  let nextReviewedBy = existing.reviewedBy;

  if (patch.markReviewed || patch.status === "Under Review" || patch.status === "Qualified") {
    nextReviewedAt = existing.reviewedAt ?? now;
    nextReviewedBy = existing.reviewedBy ?? actor.id;
    if (nextStatus === "New") {
      nextStatus = "Under Review";
    }
  }

  const nextPhone = patch.phone !== undefined ? (patch.phone?.trim() || null) : existing.phone;
  const nextPhoneNorm = nextPhone ? normalisePhone(nextPhone) : null;
  const nextEmail = patch.email !== undefined ? normaliseEmail(patch.email) : existing.email;

  await db
    .update(smLeads)
    .set({
      status: nextStatus,
      assignedTo: patch.assignedTo !== undefined ? patch.assignedTo : existing.assignedTo,
      fullName: patch.fullName?.trim() || existing.fullName,
      phone: nextPhone,
      phoneNormalised: nextPhoneNorm,
      email: nextEmail,
      interestedClass:
        patch.interestedClass !== undefined
          ? patch.interestedClass?.trim() || null
          : existing.interestedClass,
      gradeId: patch.gradeId !== undefined ? patch.gradeId : existing.gradeId,
      intakeId: patch.intakeId !== undefined ? patch.intakeId : existing.intakeId,
      reviewNotes:
        patch.reviewNotes !== undefined
          ? patch.reviewNotes.trim().slice(0, 2000)
          : existing.reviewNotes,
      reviewedAt: nextReviewedAt,
      reviewedBy: nextReviewedBy,
      updatedAt: now,
    })
    .where(eq(smLeads.id, id));

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "sm_lead.reviewed",
    entityType: "sm_lead",
    entityId: id,
    afterJson: {
      leadCode: existing.leadCode,
      status: nextStatus,
      reviewedAt: nextReviewedAt?.toISOString() ?? null,
    },
  });

  return {
    id,
    status: nextStatus,
    reviewedAt: nextReviewedAt ? nextReviewedAt.toISOString() : null,
  };
}

export async function transferSmLead(
  id: string,
  options: {
    destination: "inquiries" | "applications";
    childName?: string;
    gradeId?: string;
    intakeId?: string;
    phone?: string;
    notes?: string;
  },
  actor: SessionUser
): Promise<{
  ok: true;
  destination: "inquiries" | "applications";
  familyId: string;
  applicationId: string;
  reference: string;
  destinationUrl: string;
}> {
  if (!canManageSmLeads(actor.role)) {
    throw new ForbiddenError("You do not have permission to transfer SM Leads.");
  }

  const [lead] = await db.select().from(smLeads).where(eq(smLeads.id, id)).limit(1);
  if (!lead) throw new NotFoundError("Social media lead not found.");

  // Gate 1: Prevent duplicate transfer
  if (lead.status === "Transferred" || lead.transferredApplicationId) {
    throw new SmLeadValidationError(
      "This lead has already been transferred. Duplicate transfers are blocked.",
      409
    );
  }

  // Gate 2: Mandatory review before transfer
  if (!lead.reviewedAt) {
    throw new SmLeadValidationError(
      "Please open and mark this lead as reviewed before transferring it.",
      400
    );
  }

  // Gate 3: Block Rejected or Duplicate leads
  if (lead.status === "Duplicate" || lead.status === "Rejected") {
    throw new SmLeadValidationError(
      `Leads marked "${lead.status}" cannot be transferred. Qualify the lead first if it should proceed.`,
      400
    );
  }

  const phoneToUse = (options.phone ?? lead.phone ?? "").trim();
  const normPhone = phoneToUse ? normalisePhone(phoneToUse) : null;
  if (!normPhone) {
    throw new SmLeadValidationError(
      "A valid Kenyan or international phone number is required before transferring to Admissions. Update the phone number in the review drawer first.",
      400
    );
  }

  // Resolve grade & time-conscious intake (CBC Term 1, 2027 vs Cambridge Term 2, 2026-2027)
  let gradeId = options.gradeId || lead.gradeId;
  let intakeId = options.intakeId || lead.intakeId;

  const [allGrades, allIntakes] = await Promise.all([
    db.select().from(grades).where(eq(grades.isActive, true)).orderBy(asc(grades.sortOrder)),
    db.select().from(intakes).where(eq(intakes.isActive, true)).orderBy(asc(intakes.year), asc(intakes.term)),
  ]);

  if (!gradeId) {
    const matched = await matchGradeAndIntake(lead.interestedClass);
    gradeId = matched.gradeId ?? allGrades[0]?.id ?? null;
  }
  if (!gradeId) {
    throw new SmLeadValidationError("Choose an interested grade before transferring.", 400);
  }

  const chosenGrade = allGrades.find((g) => g.id === gradeId);
  const isCambridge = (chosenGrade?.name ?? "").toLowerCase().includes("cambridge");

  if (!intakeId) {
    const picked = pickCurrentDefaultIntake(
      allIntakes,
      new Date(),
      isCambridge ? "cambridge" : "cbc"
    );
    intakeId = picked?.id ?? allIntakes[0]?.id ?? null;
  }
  if (!intakeId) {
    throw new SmLeadValidationError("Choose an academic intake before transferring.", 400);
  }

  const childName =
    (options.childName ?? "").trim() ||
    `${lead.fullName.split(/\s+/)[0] ?? "Prospective"}'s Child (TBC)`;

  const platformName = SM_PLATFORM_LABELS[normalisePlatform(lead.platform)];
  const sourceLabel = `${platformName} — ${lead.campaignOrAccount || "Social Media"}`;
  const combinedNotes = [
    `Transferred from SM Leads (${lead.leadCode})`,
    `Platform: ${platformName} (${lead.campaignOrAccount})`,
    lead.enquiryMessage ? `Message: ${lead.enquiryMessage}` : null,
    lead.reviewNotes ? `Review notes: ${lead.reviewNotes}` : null,
    options.notes?.trim() ? `Transfer notes: ${options.notes.trim()}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const created = await createEnquiry(
    {
      channel: "social_media",
      phone: normPhone,
      guardianName: lead.fullName,
      guardianEmail: lead.email ?? undefined,
      childName,
      gradeId,
      intakeId,
      notes: combinedNotes,
      sourceLabelOverride: sourceLabel,
      admissionsServiceConsent: true,
      marketingConsent: false,
      attachToFamilyId: lead.duplicateFamilyId ?? undefined,
    },
    actor
  );

  const now = new Date();
  let destinationUrl = `/families/${created.familyId}`;

  if (options.destination === "applications") {
    await db
      .update(applications)
      .set({
        stage: "application_started",
        ...(isCambridge ? { curriculum: "bic" } : {}),
        updatedAt: now,
      })
      .where(eq(applications.id, created.applicationId));

    // Ensure official application_forms row exists so it opens immediately in Applications
    await db
      .insert(applicationForms)
      .values({
        applicationId: created.applicationId,
        status: "in_progress",
        answers: {},
        startedAt: now,
        createdBy: actor.id,
      })
      .onConflictDoNothing({ target: applicationForms.applicationId });

    await db.insert(activities).values({
      familyId: created.familyId,
      applicationId: created.applicationId,
      type: "stage_change",
      direction: "internal",
      summary: `Transferred from SM Leads (${lead.leadCode}) directly to School Applications`,
      body: combinedNotes,
      createdBy: actor.id,
    });

    destinationUrl = `/families/${created.familyId}/application-form/${created.applicationId}`;
  }

  // Preserve original SM Lead and mark Transferred
  await db
    .update(smLeads)
    .set({
      status: "Transferred",
      gradeId,
      intakeId,
      phone: normPhone,
      phoneNormalised: normPhone,
      transferredDestination: options.destination,
      transferredFamilyId: created.familyId,
      transferredApplicationId: created.applicationId,
      transferredBy: actor.id,
      transferredAt: now,
      updatedAt: now,
    })
    .where(eq(smLeads.id, id));

  await db.insert(leadTransferHistory).values({
    leadSource: "sm_lead",
    leadId: id,
    destination: options.destination,
    destinationRecordId: created.applicationId,
    destinationReference: created.reference,
    status: "succeeded",
    performedBy: actor.id,
    performedByName: actor.name,
    notes:
      options.destination === "applications"
        ? `Transferred to School Applications (${created.reference})`
        : `Transferred to Inquiries (${created.reference})`,
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: `sm_lead.transferred_${options.destination}`,
    entityType: "sm_lead",
    entityId: id,
    afterJson: {
      leadCode: lead.leadCode,
      destination: options.destination,
      familyId: created.familyId,
      applicationId: created.applicationId,
      reference: created.reference,
    },
  });

  return {
    ok: true,
    destination: options.destination,
    familyId: created.familyId,
    applicationId: created.applicationId,
    reference: created.reference,
    destinationUrl,
  };
}

export function verifySocialWebhookSecret(headerVal: string | null): boolean {
  const configured = process.env.SOCIAL_WEBHOOK_SECRET?.trim();
  if (!configured) return true;
  if (!headerVal) return false;
  const clean = headerVal.replace(/^Bearer\s+/i, "").trim();
  const a = Buffer.from(clean);
  const b = Buffer.from(configured);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
