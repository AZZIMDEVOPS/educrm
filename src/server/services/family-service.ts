import { and, asc, desc, eq, ilike, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  assessmentResults,
  capacities,
  children,
  consents,
  documents,
  documentTypes,
  emailAddressBlocks,
  families,
  familyMerges,
  grades,
  guardians,
  handoverNotes,
  inboundAttachments,
  inboundEmails,
  intakes,
  lostReasons,
  mergeRequests,
  outboundMessages,
  sections,
  socialItems,
  sequenceEnrolments,
  stageChanges,
  tasks,
  touches,
  users,
  visits,
} from "@/db/schema";
import { flagLabels, isFamilyFlagKey } from "@/lib/family-flags";
import { normaliseKenyanPhone } from "@/lib/format";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { replaceBounceTasksWithReplyTask } from "./bounce-service";
import { syncInboundEmailsOwner } from "./inbound-email-service";
import {
  syncEmailOptOutOnStaffStop,
  syncWaitingMessagesOwner,
} from "./message-service";
import {
  stopFamilySequences,
  syncSequencesOwner,
} from "./sequence-service";
import { findPossibleMatches, type PossibleFamilyMatch } from "./dedup-service";
import { getFormSummaries } from "./application-form-service";
import { ensureApplicationDocumentChecklist } from "./document-service";
import {
  ensureApplicationHasNextStep,
  recordHumanActivityAndMaybeStopClock,
} from "./clock-and-jobs-service";

export const VALID_CALL_OUTCOMES = [
  "answered",
  "no_answer",
  "busy",
  "wrong_number",
] as const;
export type CallOutcome = (typeof VALID_CALL_OUTCOMES)[number];
import { checkReferralCode, CURRENT_PARENT_TAG, getFamilyReferralView } from "./referral-service";
import { processOfferMaintenance } from "./stage-service";
import { finalizeAbandonedDraftConsents } from "./public-enquire-service";
import { listFamilyDataRequests } from "./data-request-service";
import { suggestFamilyFlags } from "./family-flags-service";

export const OWNER_ELIGIBLE_ROLES = [
  "super_admin",
  "head_of_admissions",
  "admissions_officer",
] as const;

export const STAGE_ORDER = [
  "new",
  "contacted",
  "qualified",
  "application_started",
  "application_complete",
  "interview_or_assessment",
  "offer_issued",
  "accepted",
  "enrolled",
] as const;

export const STAGE_LABELS: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  application_started: "Application started",
  application_complete: "Application complete",
  interview_or_assessment: "Interview or assessment",
  offer_issued: "Offer issued",
  accepted: "Accepted",
  enrolled: "Enrolled",
  waitlisted: "Waitlisted",
  lost: "Lost",
  closed_duplicate: "Closed as duplicate",
};

export interface FamilyListItem {
  id: string;
  displayName: string;
  estate: string | null;
  primaryGuardianName: string;
  primaryPhone: string;
  primaryEmail: string | null;
  ownerId: string | null;
  ownerName: string;
  firstSourceLabel: string | null;
  lastActivityAt: string | null;
  createdAt: string;
  hasPossibleMatch?: boolean;
  /** Flag labels, then tags. Empty for Front Office. */
  flags: string[];
  children: Array<{
    childId: string;
    applicationId: string;
    childName: string;
    gradeName: string;
    sectionId: string;
    sectionName: string;
    intakeId: string;
    intakeName: string;
    stage: string;
    reference: string;
    isPartFinished?: boolean;
    possibleDuplicateFamilyId?: string | null;
    responseTargetMissed?: boolean | null;
  }>;
}

export interface FamilyRecordPermissions {
  canEdit: boolean;
  canLogActivity: boolean;
  canManageTasks: boolean;
  canChangeOwner: boolean;
  canRecordStop: boolean;
  canUploadDocuments: boolean;
  canViewDocuments: boolean;
  canReviewDocuments: boolean;
  canManageVisits: boolean;
  canMerge: boolean;
  canRequestMerge: boolean;
  isFrontOfficeRestricted: boolean;
  isUnassignedViewOnly: boolean;
}

export class ForbiddenError extends Error {
  readonly status = 403;
  constructor(message = "You do not have permission to view this family.") {
    super(message);
  }
}

export class NotFoundError extends Error {
  readonly status = 404;
  constructor(message = "Family not found.") {
    super(message);
  }
}

/**
 * Evaluates server-side access & action permissions for a specific family.
 * - Marketing & Leadership: 403 Forbidden.
 * - Front Office: only families they created (`createdBy === actor.id`), strictly restricted view.
 * - Admissions Officer: assigned families = full officer actions; unassigned = view-only + stop-all; others = 403.
 * - Head of Admissions & Super Admin: all families, full actions including Change owner.
 */
export async function evaluateFamilyAccess(
  familyId: string,
  actor: Pick<SessionUser, "id" | "role">
): Promise<{
  family: typeof families.$inferSelect;
  permissions: FamilyRecordPermissions;
}> {
  const canViewAll = hasCapability(actor.role, "family.view_all");
  const canViewAssigned = hasCapability(actor.role, "family.view_assigned");
  const canViewOwn = hasCapability(actor.role, "family.view_own_entries");

  if (!canViewAll && !canViewAssigned && !canViewOwn) {
    throw new ForbiddenError();
  }

  const [family] = await db
    .select()
    .from(families)
    .where(and(eq(families.id, familyId), eq(families.status, "active")))
    .limit(1);

  if (!family) {
    throw new NotFoundError();
  }

  // Front Office: only families they created, restricted view
  if (actor.role === "front_office") {
    if (family.createdBy !== actor.id) {
      throw new ForbiddenError("Front Office can only view families they created.");
    }
    return {
      family,
      permissions: {
        canEdit: false,
        canLogActivity: false,
        canManageTasks: false,
        canChangeOwner: false,
        canRecordStop: false,
        canUploadDocuments: true,
        canViewDocuments: false,
        canReviewDocuments: false,
        canManageVisits: false,
        canMerge: false,
        canRequestMerge: false,
        isFrontOfficeRestricted: true,
        isUnassignedViewOnly: false,
      },
    };
  }

  // Super Admin & Head of Admissions
  if (canViewAll) {
    return {
      family,
      permissions: {
        canEdit: true,
        canLogActivity: true,
        canManageTasks: true,
        canChangeOwner: hasCapability(actor.role, "lead.assign"),
        canRecordStop: true,
        canUploadDocuments: true,
        canViewDocuments: true,
        canReviewDocuments: true,
        canManageVisits: true,
        canMerge: hasCapability(actor.role, "family.merge"),
        canRequestMerge: true,
        isFrontOfficeRestricted: false,
        isUnassignedViewOnly: false,
      },
    };
  }

  // Admissions Officer: assigned or unassigned
  const isAssignedToOfficer = family.ownerId === actor.id;
  if (!isAssignedToOfficer) {
    // Check if any application on this family is assigned to this officer
    const [appOwned] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(eq(applications.familyId, family.id), eq(applications.ownerId, actor.id))
      )
      .limit(1);

    if (!appOwned) {
      if (family.ownerId === null) {
        // Unassigned: view-only until assigned, EXCEPT may record a stop request or request a merge
        return {
          family,
          permissions: {
            canEdit: false,
            canLogActivity: false,
            canManageTasks: false,
            canChangeOwner: false,
            canRecordStop: true,
            canUploadDocuments: false,
            canViewDocuments: false,
            canReviewDocuments: false,
            canManageVisits: false,
            canMerge: false,
            canRequestMerge: true,
            isFrontOfficeRestricted: false,
            isUnassignedViewOnly: true,
          },
        };
      }
      throw new ForbiddenError("This family is assigned to another officer.");
    }
  }

  return {
    family,
    permissions: {
      canEdit: true,
      canLogActivity: true,
      canManageTasks: true,
      canChangeOwner: false,
      canRecordStop: true,
      canUploadDocuments: true,
      canViewDocuments: true,
      canReviewDocuments: true,
      canManageVisits: true,
      canMerge: false,
      canRequestMerge: true,
      isFrontOfficeRestricted: false,
      isUnassignedViewOnly: false,
    },
  };
}

export async function listFamilies(
  params: {
    q?: string;
    intakeId?: string;
    sectionId?: string;
    gradeId?: string;
    stage?: string;
    everStage?: string;
    week?: string;
    ownerId?: string;
    channel?: string;
    source?: string;
    lostReasonId?: string;
    responseStatus?: string;
    overdue?: boolean;
    capacityState?: "tracked" | "untracked";
    flag?: string;
    now?: Date;
  },
  actor: Pick<SessionUser, "id" | "role">
): Promise<FamilyListItem[]> {
  const canViewAll = hasCapability(actor.role, "family.view_all");
  const canViewAssigned = hasCapability(actor.role, "family.view_assigned");
  const canViewOwn = hasCapability(actor.role, "family.view_own_entries");

  if (!canViewAll && !canViewAssigned && !canViewOwn) {
    throw new ForbiddenError();
  }

  // Commit admissions consent for any abandoned public drafts idle >= 30 minutes
  await finalizeAbandonedDraftConsents();

  const familyConds = [eq(families.status, "active")];
  // Imported current parents live under Referral codes until they enquire themselves.
  familyConds.push(
    sql`(NOT (${CURRENT_PARENT_TAG} = ANY(${families.tags})) OR EXISTS (SELECT 1 FROM ${applications} WHERE ${applications.familyId} = ${families.id}))`
  );
  if (actor.role === "front_office") {
    familyConds.push(eq(families.createdBy, actor.id));
  } else if (!canViewAll && canViewAssigned) {
    familyConds.push(or(eq(families.ownerId, actor.id), isNull(families.ownerId))!);
  }

  if (params.ownerId) {
    if (params.ownerId === "unassigned") {
      familyConds.push(isNull(families.ownerId));
    } else {
      familyConds.push(eq(families.ownerId, params.ownerId));
    }
  }

  if (params.flag && actor.role !== "front_office" && isFamilyFlagKey(params.flag)) {
    familyConds.push(sql`${families.flags} ->> ${params.flag} = 'true'`);
  }

  const famRows = await db
    .select({
      id: families.id,
      displayName: families.displayName,
      flags: families.flags,
      tags: families.tags,
      estate: families.estate,
      primaryGuardianId: families.primaryGuardianId,
      ownerId: families.ownerId,
      ownerName: users.name,
      createdAt: families.createdAt,
    })
    .from(families)
    .leftJoin(users, eq(families.ownerId, users.id))
    .where(and(...familyConds))
    .orderBy(desc(families.updatedAt))
    .limit(250);

  if (famRows.length === 0) return [];
  const famIds = famRows.map((f) => f.id);

  const [guardRows, appRows, everStageAppIds, overdueAppIds, capGradeRows] = await Promise.all([
    db.select().from(guardians).where(inArray(guardians.familyId, famIds)),
    db
      .select({
        id: applications.id,
        familyId: applications.familyId,
        childId: children.id,
        childName: children.name,
        gradeId: applications.gradeId,
        gradeName: grades.name,
        gradeNotSure: applications.gradeNotSure,
        sectionId: sections.id,
        sectionName: sections.name,
        intakeId: intakes.id,
        intakeName: intakes.name,
        intakeNotSure: applications.intakeNotSure,
        stage: applications.stage,
        lostReasonId: applications.lostReasonId,
        firstResponseStatus: applications.firstResponseStatus,
        firstRespondedAt: applications.firstRespondedAt,
        firstResponseDueAt: applications.firstResponseDueAt,
        isPartFinished: applications.isPartFinished,
        possibleDuplicateFamilyId: applications.possibleDuplicateFamilyId,
        duplicateDismissedAt: applications.duplicateDismissedAt,
        reference: applications.reference,
        firstChannel: applications.firstChannel,
        firstSourceLabel: applications.firstSourceLabel,
        lastActivityAt: applications.lastActivityAt,
        createdAt: applications.createdAt,
      })
      .from(applications)
      .innerJoin(children, eq(applications.childId, children.id))
      .leftJoin(grades, eq(applications.gradeId, grades.id))
      .leftJoin(sections, eq(applications.sectionId, sections.id))
      .leftJoin(intakes, eq(applications.intakeId, intakes.id))
      .where(inArray(applications.familyId, famIds))
      .orderBy(desc(applications.createdAt)),
    params.everStage
      ? db
          .select({
            applicationId: stageChanges.applicationId,
            toStage: stageChanges.toStage,
          })
          .from(stageChanges)
          .innerJoin(applications, eq(applications.id, stageChanges.applicationId))
          .where(inArray(applications.familyId, famIds))
      : Promise.resolve([]),
    params.overdue
      ? db
          .select({ applicationId: tasks.applicationId })
          .from(tasks)
          .where(
            and(
              inArray(tasks.familyId, famIds),
              eq(tasks.status, "open"),
              sql`${tasks.dueAt} < NOW()`
            )
          )
      : Promise.resolve([]),
    params.capacityState
      ? db
          .select({
            gradeId: capacities.gradeId,
            places: sql<number>`COALESCE(SUM(${capacities.places}), 0)::int`,
          })
          .from(capacities)
          .where(
            params.intakeId && params.intakeId !== "all" && params.intakeId !== "not_chosen"
              ? eq(capacities.intakeId, params.intakeId)
              : undefined
          )
          .groupBy(capacities.gradeId)
      : Promise.resolve([]),
  ]);

  const STAGE_RANK: Record<string, number> = {
    new: 0,
    contacted: 1,
    qualified: 2,
    application_started: 3,
    application_complete: 4,
    interview_or_assessment: 5,
    offer_issued: 6,
    accepted: 7,
    enrolled: 8,
  };
  const OPEN_STAGE_SET = new Set([
    "new",
    "contacted",
    "qualified",
    "application_started",
    "application_complete",
    "interview_or_assessment",
    "offer_issued",
    "accepted",
  ]);

  const maxRankByApp = new Map<string, number>();
  if (params.everStage) {
    for (const sc of everStageAppIds) {
      const r = STAGE_RANK[sc.toStage];
      if (r !== undefined) {
        const prev = maxRankByApp.get(sc.applicationId) ?? 0;
        if (r > prev) maxRankByApp.set(sc.applicationId, r);
      }
    }
  }
  const overdueAppSet = new Set(overdueAppIds.map((t) => t.applicationId));
  const trackedGradeSet = new Set(
    capGradeRows.filter((c) => Number(c.places) > 0).map((c) => c.gradeId)
  );
  const now = params.now ?? new Date();

  const nairobiWeekMonday = (dt: Date): string => {
    const shifted = new Date(dt.getTime() + 3 * 60 * 60 * 1000);
    const dow = shifted.getUTCDay();
    const diff = (dow + 6) % 7;
    const mon = new Date(
      Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - diff)
    );
    return `${mon.getUTCFullYear()}-${String(mon.getUTCMonth() + 1).padStart(2, "0")}-${String(mon.getUTCDate()).padStart(2, "0")}`;
  };

  const queryRaw = params.q?.trim().toLowerCase() ?? "";
  const queryPhone = queryRaw ? normaliseKenyanPhone(queryRaw) : null;
  const isFrontOffice = actor.role === "front_office";
  const effectiveSource = params.source || params.channel;

  const matchesAppFilters = (a: (typeof appRows)[number]): boolean => {
    if (params.intakeId && params.intakeId !== "all") {
      if (params.intakeId === "not_chosen") {
        if (a.intakeId !== null) return false;
      } else if (a.intakeId !== params.intakeId) {
        return false;
      }
    }
    if (params.sectionId && params.sectionId !== "all" && a.sectionId !== params.sectionId) {
      return false;
    }
    if (params.gradeId && params.gradeId !== "all" && a.gradeId !== params.gradeId) {
      return false;
    }
    if (params.stage && params.stage !== "all") {
      if (params.stage === "open") {
        if (!OPEN_STAGE_SET.has(a.stage)) return false;
      } else if (params.stage === "taken") {
        if (a.stage !== "accepted" && a.stage !== "enrolled") return false;
      } else if (a.stage !== params.stage) {
        return false;
      }
    }
    if (params.everStage && STAGE_RANK[params.everStage] !== undefined) {
      const targetRank = STAGE_RANK[params.everStage];
      const curRank = STAGE_RANK[a.stage] ?? 0;
      const histRank = maxRankByApp.get(a.id) ?? 0;
      if (Math.max(curRank, histRank) < targetRank) return false;
    }
    if (params.week && /^\d{4}-\d{2}-\d{2}$/.test(params.week)) {
      if (nairobiWeekMonday(a.createdAt) !== params.week) return false;
    }
    if (effectiveSource && effectiveSource !== "all") {
      if (effectiveSource === "walk_in_or_open_day") {
        if (a.firstChannel !== "walk_in" && a.firstChannel !== "open_day") return false;
      } else if (a.firstChannel !== effectiveSource) {
        return false;
      }
    }
    if (params.lostReasonId && (a.stage !== "lost" || a.lostReasonId !== params.lostReasonId)) {
      return false;
    }
    if (params.responseStatus === "due") {
      const isDue =
        a.firstResponseStatus === "measured" &&
        (a.firstRespondedAt !== null ||
          (a.firstResponseDueAt !== null && a.firstResponseDueAt.getTime() < now.getTime()));
      if (!isDue) return false;
    }
    if (params.overdue && !overdueAppSet.has(a.id)) {
      return false;
    }
    if (params.capacityState === "tracked") {
      if (!a.gradeId || !trackedGradeSet.has(a.gradeId)) return false;
    } else if (params.capacityState === "untracked") {
      if (a.gradeId && trackedGradeSet.has(a.gradeId)) return false;
    }
    return true;
  };

  const hasAppFilter = Boolean(
    (params.intakeId && params.intakeId !== "all") ||
      (params.sectionId && params.sectionId !== "all") ||
      (params.gradeId && params.gradeId !== "all") ||
      (params.stage && params.stage !== "all") ||
      params.everStage ||
      params.week ||
      (effectiveSource && effectiveSource !== "all") ||
      params.lostReasonId ||
      params.responseStatus ||
      params.overdue ||
      params.capacityState
  );

  const results: FamilyListItem[] = [];

  for (const f of famRows) {
    const famGuards = guardRows.filter((g) => g.familyId === f.id);
    const primary =
      famGuards.find((g) => g.id === f.primaryGuardianId) ?? famGuards[0];
    const famAppsAll = appRows.filter(
      (a) => a.familyId === f.id && a.stage !== "closed_duplicate"
    );
    const famApps = hasAppFilter ? famAppsAll.filter(matchesAppFilters) : famAppsAll;

    if (hasAppFilter && famApps.length === 0) {
      continue;
    }

    // Search across guardian, phone, email, estate, child, intake, reference
    if (queryRaw) {
      const haystack = [
        f.displayName,
        f.estate ?? "",
        ...(isFrontOffice ? [] : f.tags),
        ...famGuards.flatMap((g) => [
          g.name,
          g.phonePrimary ?? "",
          g.phoneSecondary ?? "",
          g.email ?? "",
          g.estate ?? "",
        ]),
        ...famApps.flatMap((a) => [a.childName, a.intakeName, a.reference, a.gradeName]),
      ]
        .join(" ")
        .toLowerCase();

      const phoneHit =
        Boolean(queryPhone) &&
        famGuards.some(
          (g) =>
            (Boolean(g.phonePrimary) && g.phonePrimary === queryPhone) ||
            (Boolean(g.phoneSecondary) && g.phoneSecondary === queryPhone)
        );
      if (!haystack.includes(queryRaw) && !phoneHit) {
        continue;
      }
    }

    const earliestApp = famApps[famApps.length - 1];
    const latestActivity = famApps.reduce<Date | null>((acc, a) => {
      if (!acc || a.lastActivityAt > acc) return a.lastActivityAt;
      return acc;
    }, null);

    results.push({
      id: f.id,
      displayName: f.displayName,
      estate: f.estate ?? primary?.estate ?? null,
      primaryGuardianName: primary?.name ?? "—",
      primaryPhone: primary?.phonePrimary ?? "No phone number yet",
      primaryEmail: primary?.email ?? null,
      ownerId: f.ownerId,
      ownerName: f.ownerName ?? "Unassigned",
      firstSourceLabel: earliestApp?.firstSourceLabel ?? null,
      lastActivityAt: isFrontOffice ? null : latestActivity?.toISOString() ?? null,
      createdAt: f.createdAt.toISOString(),
      hasPossibleMatch:
        !isFrontOffice &&
        famApps.some((a) => Boolean(a.possibleDuplicateFamilyId) && !a.duplicateDismissedAt),
      flags: isFrontOffice ? [] : [...flagLabels(f.flags), ...f.tags],
      children: famApps.map((a) => {
        const isMeasured = a.firstResponseStatus === "measured";
        const isLate =
          isMeasured &&
          ((a.firstRespondedAt !== null &&
            a.firstResponseDueAt !== null &&
            a.firstRespondedAt.getTime() > a.firstResponseDueAt.getTime()) ||
            (a.firstRespondedAt === null &&
              a.firstResponseDueAt !== null &&
              a.firstResponseDueAt.getTime() < now.getTime()));
        const isOnTarget =
          isMeasured &&
          a.firstRespondedAt !== null &&
          (a.firstResponseDueAt === null ||
            a.firstRespondedAt.getTime() <= a.firstResponseDueAt.getTime());

        return {
          childId: a.childId,
          applicationId: a.id,
          childName: a.childName,
          gradeName: a.gradeName ?? (a.gradeNotSure ? "Not sure yet" : "Not chosen yet"),
          sectionId: a.sectionId ?? "",
          sectionName: a.sectionName ?? "Not chosen yet",
          intakeId: a.intakeId ?? "",
          intakeName: a.intakeName ?? (a.intakeNotSure ? "Not sure yet" : "Not chosen yet"),
          stage: a.stage,
          reference: a.reference,
          isPartFinished: a.isPartFinished,
          possibleDuplicateFamilyId:
            isFrontOffice || a.duplicateDismissedAt ? null : a.possibleDuplicateFamilyId,
          responseTargetMissed: isLate ? true : isOnTarget ? false : null,
        };
      }),
    });
  }

  return results;
}

export type ActivityFilter =
  | "all"
  | "messages"
  | "calls"
  | "visits"
  | "notes"
  | "changes";

function activityTypesForFilter(filter: ActivityFilter): string[] | null {
  switch (filter) {
    case "all":
      return null;
    case "messages":
      return ["email", "hand_logged_message"];
    case "calls":
      return ["call"];
    case "visits":
      return ["visit"];
    case "notes":
      return ["note"];
    case "changes":
      return ["handover", "stage_change", "document", "system"];
  }
}

export async function getFamilyActivities(params: {
  familyId: string;
  actor: Pick<SessionUser, "id" | "role">;
  filter?: ActivityFilter;
  offset?: number;
  limit?: number;
}) {
  const { family, permissions } = await evaluateFamilyAccess(
    params.familyId,
    params.actor
  );

  // Front Office sees ONLY the initial entry they captured (no later history or notes)
  if (permissions.isFrontOfficeRestricted) {
    const initialRows = await db
      .select({
        id: activities.id,
        type: activities.type,
        direction: activities.direction,
        summary: activities.summary,
        body: activities.body,
        outcome: activities.outcome,
        createdAt: activities.createdAt,
        createdByName: users.name,
      })
      .from(activities)
      .leftJoin(users, eq(activities.createdBy, users.id))
      .where(
        and(
          eq(activities.familyId, family.id),
          eq(activities.createdBy, params.actor.id)
        )
      )
      .orderBy(asc(activities.createdAt))
      .limit(5);

    return {
      items: initialRows.map((r) => ({
        ...r,
        isBounced: false,
        createdAt: r.createdAt.toISOString(),
      })),
      hasMore: false,
    };
  }

  const limit = Math.min(Math.max(params.limit ?? 20, 1), 50);
  const offset = Math.max(params.offset ?? 0, 0);
  const types = activityTypesForFilter(params.filter ?? "all");

  const whereConds = [eq(activities.familyId, family.id)];
  if (types) {
    whereConds.push(inArray(activities.type, types as never));
  }

  const rows = await db
    .select({
      id: activities.id,
      type: activities.type,
      direction: activities.direction,
      summary: activities.summary,
      body: activities.body,
      outcome: activities.outcome,
      metadata: activities.metadata,
      createdAt: activities.createdAt,
      createdByName: users.name,
    })
    .from(activities)
    .leftJoin(users, eq(activities.createdBy, users.id))
    .where(and(...whereConds))
    .orderBy(desc(activities.createdAt))
    .offset(offset)
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);

  // Fix 6: Identify outbound emails that bounced so history displays a red "Bounced" badge
  const outboundIds = pageRows
    .map((r) => {
      const m = r.metadata as { outboundMessageId?: string } | null;
      return r.type === "email" && r.direction === "outbound" && m?.outboundMessageId
        ? m.outboundMessageId
        : null;
    })
    .filter((id): id is string => Boolean(id));

  const bouncedSet = new Set<string>();
  if (outboundIds.length > 0) {
    const bouncedRows = await db
      .select({ id: outboundMessages.id })
      .from(outboundMessages)
      .where(and(inArray(outboundMessages.id, outboundIds), eq(outboundMessages.status, "bounced")));
    for (const b of bouncedRows) bouncedSet.add(b.id);
  }

  return {
    items: pageRows.map((r) => {
      const m = r.metadata as { outboundMessageId?: string } | null;
      const isBounced = Boolean(m?.outboundMessageId && bouncedSet.has(m.outboundMessageId));
      return {
        id: r.id,
        type: r.type,
        direction: r.direction,
        summary: r.summary,
        body: r.body,
        outcome: r.outcome,
        isBounced,
        createdAt: r.createdAt.toISOString(),
        createdByName: r.createdByName,
      };
    }),
    hasMore,
  };
}

/**
 * If a family was merged into another active family, returns the surviving family ID
 * if the actor is permitted to open that surviving family (otherwise null).
 */
export async function getMergedFamilyRedirectTarget(
  familyId: string,
  actor: Pick<SessionUser, "id" | "role">
): Promise<string | null> {
  const [fam] = await db
    .select({ id: families.id, status: families.status })
    .from(families)
    .where(eq(families.id, familyId))
    .limit(1);
  if (!fam || fam.status !== "merged") return null;

  const [mergeRow] = await db
    .select({ survivingFamilyId: familyMerges.survivingFamilyId })
    .from(familyMerges)
    .where(
      and(eq(familyMerges.mergedFamilyId, familyId), isNull(familyMerges.reversedAt))
    )
    .orderBy(desc(familyMerges.mergedAt))
    .limit(1);
  if (!mergeRow) return null;

  try {
    await evaluateFamilyAccess(mergeRow.survivingFamilyId, actor);
    return mergeRow.survivingFamilyId;
  } catch {
    return null;
  }
}

/** Files with no member of staff behind them came from the family, or from an email they sent. */
function unnamedUploader(doc: { uploadedByFamily: boolean }): string {
  return doc.uploadedByFamily ? "Family (application form)" : "Staff";
}

export async function getFamilyRecord(
  familyId: string,
  actor: SessionUser,
  options?: { skipAudit?: boolean }
) {
  await finalizeAbandonedDraftConsents();
  await processOfferMaintenance();
  const { family, permissions } = await evaluateFamilyAccess(familyId, actor);

  // Every opening of a family record is logged (DPA-09 / AUD-01)
  if (!options?.skipAudit) {
    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "family.read",
      entityType: "family",
      entityId: family.id,
      afterJson: {
        restricted: permissions.isFrontOfficeRestricted,
      },
    });
  }

  const [
    ownerRow,
    guardRows,
    appRows,
    openTasks,
    initialActivities,
    activeOwners,
  ] = await Promise.all([
    family.ownerId
      ? db
          .select({ id: users.id, name: users.name, status: users.status })
          .from(users)
          .where(eq(users.id, family.ownerId))
          .limit(1)
      : Promise.resolve([]),
    db
      .select()
      .from(guardians)
      .where(eq(guardians.familyId, family.id))
      .orderBy(asc(guardians.createdAt)),
    db
      .select({
        applicationId: applications.id,
        reference: applications.reference,
        childId: children.id,
        childName: children.name,
        currentSchool: children.currentSchool,
        gradeId: grades.id,
        gradeName: grades.name,
        gradeNotSure: applications.gradeNotSure,
        sectionSlug: sections.slug,
        sectionName: sections.name,
        intakeId: intakes.id,
        intakeName: intakes.name,
        intakeNotSure: applications.intakeNotSure,
        intakeTerm: intakes.term,
        stage: applications.stage,
        offerIssuedAt: applications.offerIssuedAt,
        offerExpiresAt: applications.offerExpiresAt,
        offerLapsedAt: applications.offerLapsedAt,
        acceptedAt: applications.acceptedAt,
        acceptanceMethod: applications.acceptanceMethod,
        acceptanceFeePaid: applications.acceptanceFeePaid,
        admissionNumber: applications.admissionNumber,
        waitlistPosition: applications.waitlistPosition,
        lostReasonId: applications.lostReasonId,
        lostReasonNote: applications.lostReasonNote,
        lostReasonLabel: lostReasons.label,
        isPartFinished: applications.isPartFinished,
        possibleDuplicateFamilyId: applications.possibleDuplicateFamilyId,
        duplicateDismissedAt: applications.duplicateDismissedAt,
        draftConsentAt: applications.draftConsentAt,
        draftConsentCommittedAt: applications.draftConsentCommittedAt,
        draftConsentVersion: applications.draftConsentVersion,
        draftConsentWording: applications.draftConsentWording,
        curriculum: applications.curriculum,
        childAgeText: applications.childAgeText,
        pathway: applications.pathway,
        referralCodeRaw: applications.referralCodeRaw,
        referredByGuardianId: applications.referredByGuardianId,
        ownerId: applications.ownerId,
        ownerName: users.name,
        firstChannel: applications.firstChannel,
        firstSourceLabel: applications.firstSourceLabel,
        createdAt: applications.createdAt,
        closedAt: applications.closedAt,
      })
      .from(applications)
      .innerJoin(children, eq(applications.childId, children.id))
      .leftJoin(grades, eq(applications.gradeId, grades.id))
      .leftJoin(sections, eq(applications.sectionId, sections.id))
      .leftJoin(intakes, eq(applications.intakeId, intakes.id))
      .leftJoin(users, eq(applications.ownerId, users.id))
      .leftJoin(lostReasons, eq(applications.lostReasonId, lostReasons.id))
      .where(eq(applications.familyId, family.id))
      .orderBy(asc(applications.createdAt)),
    permissions.isFrontOfficeRestricted
      ? Promise.resolve([])
      : db
          .select({
            id: tasks.id,
            applicationId: tasks.applicationId,
            type: tasks.type,
            title: tasks.title,
            dueAt: tasks.dueAt,
            ownerId: tasks.ownerId,
            ownerName: users.name,
          })
          .from(tasks)
          .leftJoin(users, eq(tasks.ownerId, users.id))
          .where(and(eq(tasks.familyId, family.id), eq(tasks.status, "open")))
          .orderBy(asc(tasks.dueAt)),
    getFamilyActivities({
      familyId: family.id,
      actor,
      filter: "all",
      offset: 0,
      limit: 20,
    }),
    permissions.canChangeOwner
      ? db
          .select({ id: users.id, name: users.name, role: users.role })
          .from(users)
          .where(
            and(
              eq(users.status, "active"),
              inArray(users.role, [...OWNER_ELIGIBLE_ROLES])
            )
          )
          .orderBy(asc(users.name))
      : Promise.resolve([]),
  ]);

  const appIds = appRows.map((a) => a.applicationId);
  const guardIds = guardRows.map((g) => g.id);
  const visibleGuards = guardRows.filter((g) => !g.mergedIntoGuardianId);

  // Ensure default checklist rows exist for active (non-closed_duplicate) applications only
  for (const appRow of appRows) {
    if (appRow.stage !== "closed_duplicate") {
      await ensureApplicationDocumentChecklist(appRow.applicationId);
    }
  }

  const [
    docRows,
    capRows,
    touchRows,
    consentRows,
    visitRows,
    assessmentRows,
    activeStaffRows,
    reversibleMergeRows,
    pendingMergeReqRows,
  ] = await Promise.all([
    appIds.length > 0
      ? db
          .select({
            id: documents.id,
            applicationId: documents.applicationId,
            documentTypeId: documents.documentTypeId,
            docTypeName: documentTypes.name,
            exemptSectionSlugs: documentTypes.exemptSectionSlugs,
            status: documents.status,
            rejectionReason: documents.rejectionReason,
            version: documents.version,
            isCurrent: documents.isCurrent,
            storagePath: documents.storagePath,
            originalFilename: documents.originalFilename,
            sizeBytes: documents.sizeBytes,
            uploadedAt: documents.uploadedAt,
            uploadedByName: users.name,
            uploadedByFamily: documents.uploadedByFamily,
            createdAt: documents.createdAt,
            sortOrder: documentTypes.sortOrder,
          })
          .from(documents)
          .innerJoin(documentTypes, eq(documents.documentTypeId, documentTypes.id))
          .leftJoin(users, eq(documents.uploadedBy, users.id))
          .where(inArray(documents.applicationId, appIds))
          .orderBy(asc(documentTypes.sortOrder), desc(documents.version))
      : Promise.resolve([]),
    appIds.length > 0 ? db.select().from(capacities) : Promise.resolve([]),
    appIds.length > 0
      ? db
          .select()
          .from(touches)
          .where(inArray(touches.applicationId, appIds))
          .orderBy(asc(touches.createdAt))
      : Promise.resolve([]),
    !permissions.isFrontOfficeRestricted && guardIds.length > 0
      ? db
          .select({
            id: consents.id,
            guardianId: consents.guardianId,
            guardianName: guardians.name,
            purpose: consents.purpose,
            channel: consents.channel,
            wordingVersion: consents.wordingVersion,
            wordingText: consents.wordingText,
            action: consents.action,
            createdAt: consents.createdAt,
          })
          .from(consents)
          .innerJoin(guardians, eq(consents.guardianId, guardians.id))
          .where(inArray(consents.guardianId, guardIds))
          .orderBy(desc(consents.createdAt))
      : Promise.resolve([]),
    !permissions.isFrontOfficeRestricted && appIds.length > 0
      ? db
          .select({
            id: visits.id,
            applicationId: visits.applicationId,
            type: visits.type,
            startsAt: visits.startsAt,
            endsAt: visits.endsAt,
            hostId: visits.hostId,
            slotId: visits.slotId,
            hostName: users.name,
            status: visits.status,
            notes: visits.notes,
            createdAt: visits.createdAt,
          })
          .from(visits)
          .leftJoin(users, eq(visits.hostId, users.id))
          .where(inArray(visits.applicationId, appIds))
          .orderBy(desc(visits.startsAt))
      : Promise.resolve([]),
    !permissions.isFrontOfficeRestricted && appIds.length > 0
      ? db
          .select({
            id: assessmentResults.id,
            applicationId: assessmentResults.applicationId,
            visitId: assessmentResults.visitId,
            areas: assessmentResults.areas,
            scoreSummary: assessmentResults.scoreSummary,
            assessorName: users.name,
            comments: assessmentResults.comments,
            recommendation: assessmentResults.recommendation,
            createdAt: assessmentResults.createdAt,
          })
          .from(assessmentResults)
          .leftJoin(users, eq(assessmentResults.assessorId, users.id))
          .where(inArray(assessmentResults.applicationId, appIds))
          .orderBy(desc(assessmentResults.createdAt))
      : Promise.resolve([]),
    permissions.canManageVisits
      ? db
          .select({ id: users.id, name: users.name, role: users.role })
          .from(users)
          .where(eq(users.status, "active"))
          .orderBy(asc(users.name))
      : Promise.resolve([]),
    permissions.canMerge
      ? db
          .select({
            id: familyMerges.id,
            mergedFamilyId: familyMerges.mergedFamilyId,
            mergedAt: familyMerges.mergedAt,
            reversibleUntil: familyMerges.reversibleUntil,
            reversedAt: familyMerges.reversedAt,
            mergedByName: users.name,
          })
          .from(familyMerges)
          .leftJoin(users, eq(familyMerges.mergedBy, users.id))
          .where(
            and(
              eq(familyMerges.survivingFamilyId, family.id),
              isNull(familyMerges.reversedAt)
            )
          )
          .orderBy(desc(familyMerges.mergedAt))
          .limit(5)
      : Promise.resolve([]),
    !permissions.isFrontOfficeRestricted
      ? db
          .select({
            sourceFamilyId: mergeRequests.sourceFamilyId,
            targetFamilyId: mergeRequests.targetFamilyId,
          })
          .from(mergeRequests)
          .where(
            and(
              eq(mergeRequests.status, "pending"),
              or(
                eq(mergeRequests.sourceFamilyId, family.id),
                eq(mergeRequests.targetFamilyId, family.id)
              )
            )
          )
      : Promise.resolve([]),
  ]);

  const referrals = permissions.isFrontOfficeRestricted
    ? null
    : await getFamilyReferralView(
        guardRows,
        appRows.map((a) => a.referredByGuardianId),
        actor
      );
  const ownReferralCodeAppIds = new Set<string>();
  for (const a of referrals ? appRows : []) {
    if (!a.referralCodeRaw || a.referredByGuardianId) continue;
    const check = await checkReferralCode(a.referralCodeRaw, {
      phones: guardRows.flatMap((g) => [g.phonePrimary, g.phoneSecondary]),
      familyId,
    });
    if (check.status === "own") ownReferralCodeAppIds.add(a.applicationId);
  }

  // First source (immutable earliest application) & later touches
  const firstApp = appRows[0];
  const laterTouchLabels = Array.from(
    new Set(
      touchRows
        .filter((t, idx) => idx > 0 || !t.isFirstTouch)
        .map((t) => t.sourceLabel)
    )
  ).filter((lbl) => lbl !== firstApp?.firstSourceLabel);

  // Build consent summary per purpose (hidden for Front Office)
  const latestAdmissionsConsent = consentRows.find(
    (c) => c.purpose === "admissions_service"
  );
  const latestMarketingConsent = consentRows.find(
    (c) => c.purpose === "marketing"
  );
  const anyOptedOut = guardRows.some((g) => g.optedOutAll);

  const primaryGuardian =
    guardRows.find((g) => g.id === family.primaryGuardianId) ?? guardRows[0];

  const soonestTask = openTasks[0] ?? null;

  const formSummaries = permissions.isFrontOfficeRestricted
    ? null
    : await getFormSummaries(appIds);

  const [lostReasonRows, gradeOptionRows, intakeOptionRows, activeSeqRows] = await Promise.all([
    !permissions.isFrontOfficeRestricted
      ? db
          .select({
            id: lostReasons.id,
            slug: lostReasons.slug,
            label: lostReasons.label,
            requiresNote: lostReasons.requiresNote,
          })
          .from(lostReasons)
          .where(eq(lostReasons.isActive, true))
          .orderBy(asc(lostReasons.sortOrder))
      : Promise.resolve([]),
    permissions.canEdit
      ? db
          .select({
            id: grades.id,
            name: grades.name,
            sectionName: sections.name,
            sectionSlug: sections.slug,
          })
          .from(grades)
          .innerJoin(sections, eq(sections.id, grades.sectionId))
          .where(eq(grades.isActive, true))
          .orderBy(asc(sections.sortOrder), asc(grades.sortOrder))
      : Promise.resolve([]),
    permissions.canEdit
      ? db
          .select({
            id: intakes.id,
            name: intakes.name,
            isDefault: intakes.isDefault,
          })
          .from(intakes)
          .where(eq(intakes.isActive, true))
          .orderBy(asc(intakes.year), asc(intakes.term))
      : Promise.resolve([]),
    !permissions.isFrontOfficeRestricted && appRows.length > 0
      ? db
          .select({
            id: sequenceEnrolments.id,
            applicationId: sequenceEnrolments.applicationId,
            sequenceId: sequenceEnrolments.sequenceId,
            guardianId: sequenceEnrolments.guardianId,
            sequenceName: sequenceEnrolments.sequenceName,
            category: sequenceEnrolments.category,
            currentStep: sequenceEnrolments.currentStep,
            stepsSnapshotJson: sequenceEnrolments.stepsSnapshotJson,
            nextStepAt: sequenceEnrolments.nextStepAt,
            startedAt: sequenceEnrolments.startedAt,
          })
          .from(sequenceEnrolments)
          .where(
            and(
              inArray(
                sequenceEnrolments.applicationId,
                appRows.map((a) => a.applicationId)
              ),
              eq(sequenceEnrolments.status, "active")
            )
          )
      : Promise.resolve([]),
  ]);

  const waitingSeqDraftRows =
    !permissions.isFrontOfficeRestricted && activeSeqRows.length > 0
      ? await db
          .select({
            id: outboundMessages.id,
            sequenceEnrolmentId: outboundMessages.sequenceEnrolmentId,
            sequenceStepOrder: outboundMessages.sequenceStepOrder,
            status: outboundMessages.status,
          })
          .from(outboundMessages)
          .where(
            and(
              inArray(
                outboundMessages.sequenceEnrolmentId,
                activeSeqRows.map((s) => s.id)
              ),
              inArray(outboundMessages.status, [
                "draft",
                "queued",
                "scheduled",
                "held_quiet_hours",
                "failed",
              ])
            )
          )
      : [];

  return {
    family: {
      id: family.id,
      displayName: family.displayName,
      estate: family.estate ?? primaryGuardian?.estate ?? null,
      ownerId: family.ownerId,
      ownerName: ownerRow[0]?.name ?? "Unassigned",
      ownerStatus: ownerRow[0]?.status ?? null,
      firstHeardLabel: firstApp
        ? `${firstApp.firstSourceLabel}`
        : null,
      firstHeardAt: firstApp ? firstApp.createdAt.toISOString() : family.createdAt.toISOString(),
      laterTouches: laterTouchLabels,
      createdAt: family.createdAt.toISOString(),
    },
    flags: permissions.isFrontOfficeRestricted
      ? null
      : {
          flags: family.flags,
          tags: family.tags,
          systemTags: family.tags.filter((t) => t === CURRENT_PARENT_TAG),
          suggestions: permissions.canEdit ? suggestFamilyFlags(family, appRows) : [],
        },
    dataRequests: await listFamilyDataRequests(family.id, actor),
    permissions,
    nextStep: soonestTask
      ? {
          id: soonestTask.id,
          applicationId: soonestTask.applicationId,
          type: soonestTask.type,
          title: soonestTask.title,
          dueAt: soonestTask.dueAt.toISOString(),
          ownerName: soonestTask.ownerName ?? ownerRow[0]?.name ?? "Unassigned",
        }
      : null,
    guardians: visibleGuards.map((g) => ({
      id: g.id,
      name: g.name,
      relationship: g.relationship,
      isPrimary: g.id === (family.primaryGuardianId ?? visibleGuards[0]?.id),
      phonePrimary: g.phonePrimary,
      email: g.email,
      estate: g.estate,
      preferredChannel: g.preferredChannel,
      preferredLanguage: g.preferredLanguage,
      preferredTimeNote: g.preferredTimeNote,
      contactBasis: g.contactBasis ?? null,
      contactBasisAt: g.contactBasisAt ? g.contactBasisAt.toISOString() : null,
      optedOutAll: permissions.isFrontOfficeRestricted ? false : g.optedOutAll,
      optedOutAt:
        permissions.isFrontOfficeRestricted || !g.optedOutAt
          ? null
          : g.optedOutAt.toISOString(),
      referral: referrals?.byGuardian[g.id] ?? null,
    })),
    consent: permissions.isFrontOfficeRestricted
      ? null
      : (() => {
          const pendingApp = appRows.find(
            (a) => a.isPartFinished && a.draftConsentAt && !a.draftConsentCommittedAt
          );
          return {
            optedOutAll: anyOptedOut,
            admissionsAgreed:
              !anyOptedOut && latestAdmissionsConsent?.action === "given",
            marketingAgreed:
              !anyOptedOut && latestMarketingConsent?.action === "given",
            pendingDraftConsent:
              !anyOptedOut && !latestAdmissionsConsent && pendingApp?.draftConsentAt
                ? {
                    at: pendingApp.draftConsentAt.toISOString(),
                    wordingVersion: pendingApp.draftConsentVersion ?? "web-admissions-v1",
                    wordingText: pendingApp.draftConsentWording ?? "",
                  }
                : null,
            latestSummary: latestAdmissionsConsent
              ? {
                  guardianName: latestAdmissionsConsent.guardianName,
                  channel: latestAdmissionsConsent.channel,
                  at: latestAdmissionsConsent.createdAt.toISOString(),
                  wordingVersion: latestAdmissionsConsent.wordingVersion,
                  wordingText: latestAdmissionsConsent.wordingText,
                }
              : null,
            ledger: consentRows.map((c) => ({
              id: c.id,
              guardianName: c.guardianName,
              purpose: c.purpose,
              channel: c.channel,
              action: c.action,
              wordingVersion: c.wordingVersion,
              wordingText: c.wordingText,
              createdAt: c.createdAt.toISOString(),
            })),
          };
        })(),
    children: appRows.map((a) => {
      const cap = capRows.find(
        (c) => c.intakeId === a.intakeId && c.gradeId === a.gradeId
      );
      const childTask = openTasks.find((t) => t.applicationId === a.applicationId);
      const firstTouch = touchRows.find(
        (t) => t.applicationId === a.applicationId && t.isFirstTouch
      ) ?? touchRows.find((t) => t.applicationId === a.applicationId);
      const stageIdx = STAGE_ORDER.indexOf(a.stage as (typeof STAGE_ORDER)[number]);

      const campaignParts = firstTouch
        ? [
            firstTouch.utmSource ? `source: ${firstTouch.utmSource}` : null,
            firstTouch.utmMedium ? `medium: ${firstTouch.utmMedium}` : null,
            firstTouch.utmCampaign ? `campaign: ${firstTouch.utmCampaign}` : null,
            firstTouch.utmContent ? `content: ${firstTouch.utmContent}` : null,
            firstTouch.utmTerm ? `term: ${firstTouch.utmTerm}` : null,
          ].filter(Boolean)
        : [];

      return {
        applicationId: a.applicationId,
        reference: a.reference,
        childId: a.childId,
        childName: a.childName,
        currentSchool: a.currentSchool,
        gradeId: a.gradeId,
        gradeName: a.gradeName ?? (a.gradeNotSure ? "Not sure yet" : "Not chosen yet"),
        sectionSlug: a.sectionSlug,
        sectionName: a.sectionName ?? "Not chosen yet",
        intakeId: a.intakeId,
        intakeName: a.intakeName ?? (a.intakeNotSure ? "Not sure yet" : "Not chosen yet"),
        stage: a.stage,
        stageLabel: STAGE_LABELS[a.stage] ?? a.stage,
        gradeNotSure: a.gradeNotSure,
        intakeNotSure: a.intakeNotSure,
        offerIssuedAt: a.offerIssuedAt?.toISOString() ?? null,
        offerExpiresAt: a.offerExpiresAt?.toISOString() ?? null,
        offerLapsedAt: a.offerLapsedAt?.toISOString() ?? null,
        acceptedAt: a.acceptedAt?.toISOString() ?? null,
        acceptanceMethod: a.acceptanceMethod ?? null,
        acceptanceFeePaid: a.acceptanceFeePaid,
        admissionNumber: a.admissionNumber ?? null,
        waitlistPosition: a.waitlistPosition ?? null,
        lostReasonLabel: a.lostReasonLabel ?? null,
        lostReasonNote: a.lostReasonNote ?? null,
        isPartFinished: a.isPartFinished,
        possibleDuplicateFamilyId:
          permissions.isFrontOfficeRestricted || a.duplicateDismissedAt
            ? null
            : a.possibleDuplicateFamilyId,
        enquiryDetails: permissions.isFrontOfficeRestricted
          ? null
          : {
              currentSchool: a.currentSchool,
              childAgeText: a.childAgeText,
              curriculum: a.curriculum,
              pathway: a.pathway,
              referralCodeRaw: a.referralCodeRaw,
              referralRecognised: Boolean(a.referredByGuardianId),
              referralIsOwnCode: ownReferralCodeAppIds.has(a.applicationId),
              referredBy: a.referredByGuardianId
                ? (referrals?.referrers[a.referredByGuardianId] ?? null)
                : null,
              qrCode: firstTouch?.qrCode ?? null,
              eventCode: firstTouch?.eventCode ?? null,
              campaignSummary: campaignParts.length > 0 ? campaignParts.join(" · ") : null,
            },
        stageNumber: stageIdx >= 0 ? stageIdx + 1 : null,
        ownerName: a.ownerName ?? ownerRow[0]?.name ?? "Unassigned",
        placesLeft: cap ? Math.max(0, cap.places - cap.enrolled - cap.reserved) : null,
        placesTotal: cap ? cap.places : null,
        nextStep: childTask
          ? {
              title: childTask.title,
              dueAt: childTask.dueAt.toISOString(),
            }
          : null,
        applicationForm: formSummaries?.get(a.applicationId) ?? null,
        activeSequence: (() => {
          if (permissions.isFrontOfficeRestricted) return null;
          const seq = activeSeqRows.find((s) => s.applicationId === a.applicationId);
          if (!seq) return null;
          const totalSteps = Array.isArray(seq.stepsSnapshotJson) ? seq.stepsSnapshotJson.length : 0;
          const waitingDraft = waitingSeqDraftRows.find((d) => d.sequenceEnrolmentId === seq.id);
          const displayStep =
            waitingDraft?.sequenceStepOrder ??
            Math.min(seq.currentStep, Math.max(1, totalSteps));
          const guardName =
            guardRows.find((g) => g.id === seq.guardianId)?.name ?? null;
          return {
            enrolmentId: seq.id,
            sequenceId: seq.sequenceId,
            sequenceName: seq.sequenceName,
            category: seq.category,
            guardianId: seq.guardianId ?? "",
            guardianName: guardName,
            completedSteps: Math.max(0, seq.currentStep - 1),
            displayStep,
            totalSteps,
            nextStepAt: seq.nextStepAt ? seq.nextStepAt.toISOString() : null,
            hasWaitingDraft: Boolean(waitingDraft),
            waitingDraftStatus: waitingDraft?.status ?? null,
            startedAt: seq.startedAt.toISOString(),
          };
        })(),
        documents: (() => {
          const appDocs = docRows.filter((d) => d.applicationId === a.applicationId);
          const currentDocs = appDocs.filter((d) => d.isCurrent);
          return currentDocs.map((d) => {
            const prevs = permissions.canViewDocuments
              ? appDocs
                  .filter(
                    (p) =>
                      !p.isCurrent &&
                      p.documentTypeId === d.documentTypeId &&
                      Boolean(p.storagePath)
                  )
                  .map((p) => ({
                    id: p.id,
                    version: p.version,
                    originalFilename: p.originalFilename,
                    status: p.status,
                    uploadedAt: (p.uploadedAt ?? p.createdAt).toISOString(),
                    uploadedByName: p.uploadedByName ?? unnamedUploader(p),
                  }))
              : [];
            const isExempt = Boolean(
              a.sectionSlug &&
                Array.isArray(d.exemptSectionSlugs) &&
                d.exemptSectionSlugs.includes(a.sectionSlug)
            );
            return {
              id: d.id,
              documentTypeId: d.documentTypeId,
              name: d.docTypeName,
              status: d.status,
              isExempt,
              rejectionReason: permissions.isFrontOfficeRestricted ? null : d.rejectionReason,
              version: d.version,
              hasFile: Boolean(d.storagePath),
              originalFilename: permissions.canViewDocuments ? d.originalFilename : null,
              sizeBytes: permissions.canViewDocuments ? d.sizeBytes : null,
              uploadedAt:
                permissions.canViewDocuments && d.storagePath
                  ? (d.uploadedAt ?? d.createdAt).toISOString()
                  : null,
              uploadedByName:
                permissions.canViewDocuments && d.storagePath ? d.uploadedByName ?? unnamedUploader(d) : null,
              previousVersions: prevs,
            };
          });
        })(),
        visits: permissions.isFrontOfficeRestricted
          ? []
          : visitRows
              .filter((v) => v.applicationId === a.applicationId)
              .map((v) => ({
                id: v.id,
                type: v.type,
                startsAt: v.startsAt.toISOString(),
                endsAt: v.endsAt.toISOString(),
                slotId: v.slotId,
                hostName: v.hostName ?? "Unassigned",
                status: v.status,
                notes: v.notes,
              })),
        assessments: permissions.isFrontOfficeRestricted
          ? []
          : assessmentRows
              .filter((ar) => ar.applicationId === a.applicationId)
              .map((ar) => ({
                id: ar.id,
                visitId: ar.visitId,
                areas: ar.areas ?? {},
                scoreSummary: ar.scoreSummary,
                assessorName: ar.assessorName ?? "Staff",
                comments: ar.comments,
                recommendation: ar.recommendation,
                createdAt: ar.createdAt.toISOString(),
              })),
      };
    }),
    activities: initialActivities,
    socialItems: permissions.isFrontOfficeRestricted
      ? []
      : await db
          .select({
            id: socialItems.id,
            activityId: socialItems.activityId,
            platform: socialItems.platform,
            permalink: socialItems.permalink,
            postText: socialItems.postText,
            repliedAt: socialItems.repliedAt,
          })
          .from(socialItems)
          .where(eq(socialItems.familyId, family.id))
          .orderBy(desc(socialItems.occurredAt))
          .limit(100),
    inboundEmails: permissions.isFrontOfficeRestricted
      ? []
      : await (async () => {
          const rows = await db
            .select({
              id: inboundEmails.id,
              activityId: inboundEmails.activityId,
              fromEmail: inboundEmails.fromEmail,
              fromName: inboundEmails.fromName,
              subject: inboundEmails.subject,
              bodyText: inboundEmails.bodyText,
              rfcMessageId: inboundEmails.rfcMessageId,
              referencesHeader: inboundEmails.referencesHeader,
              receivedAt: inboundEmails.receivedAt,
              senderNotOnRecord: inboundEmails.senderNotOnRecord,
              needsReply: inboundEmails.needsReply,
              redactedNote: inboundEmails.redactedNote,
              stopWordHint: inboundEmails.stopWordHint,
              stopWordTriggered: inboundEmails.stopWordTriggered,
              applicationId: inboundEmails.applicationId,
            })
            .from(inboundEmails)
            .where(eq(inboundEmails.familyId, family.id))
            .orderBy(desc(inboundEmails.receivedAt))
            .limit(50);

          const eIds = rows.map((r) => r.id);
          const attRows =
            eIds.length > 0
              ? await db
                  .select({
                    id: inboundAttachments.id,
                    inboundEmailId: inboundAttachments.inboundEmailId,
                    originalFilename: inboundAttachments.originalFilename,
                    mimeType: inboundAttachments.mimeType,
                    sizeBytes: inboundAttachments.sizeBytes,
                    status: inboundAttachments.status,
                    blockReason: inboundAttachments.blockReason,
                    virusScanned: inboundAttachments.virusScanned,
                    filedDocumentId: inboundAttachments.filedDocumentId,
                  })
                  .from(inboundAttachments)
                  .where(inArray(inboundAttachments.inboundEmailId, eIds))
                  .orderBy(asc(inboundAttachments.createdAt), asc(inboundAttachments.id))
              : [];
          const attMap = new Map<string, typeof attRows>();
          for (const a of attRows) {
            const list = attMap.get(a.inboundEmailId) ?? [];
            list.push(a);
            attMap.set(a.inboundEmailId, list);
          }
          return rows.map((r) => ({
            ...r,
            receivedAt: r.receivedAt.toISOString(),
            attachments: attMap.get(r.id) ?? [],
          }));
        })(),
    emailBlocks: permissions.isFrontOfficeRestricted
      ? []
      : await (async () => {
          const emails = Array.from(
            new Set(
              guardRows
                .map((g) => g.email?.trim().toLowerCase())
                .filter((e): e is string => Boolean(e))
            )
          );
          if (emails.length === 0) return [];
          const blocks = await db
            .select({
              emailNormalised: emailAddressBlocks.emailNormalised,
              smtpCode: emailAddressBlocks.smtpCode,
              reason: emailAddressBlocks.reason,
              blockedAt: emailAddressBlocks.blockedAt,
            })
            .from(emailAddressBlocks)
            .where(
              and(
                inArray(emailAddressBlocks.emailNormalised, emails),
                isNull(emailAddressBlocks.clearedAt)
              )
            );
          const results = [];
          for (const b of blocks) {
            const [wroteAfter] = await db
              .select({ id: inboundEmails.id })
              .from(inboundEmails)
              .where(
                and(
                  sql`LOWER(${inboundEmails.fromEmail}) = ${b.emailNormalised}`,
                  sql`${inboundEmails.receivedAt} > ${b.blockedAt}`,
                  inArray(inboundEmails.status, ["threaded", "new_enquiry", "needs_matching"])
                )
              )
              .limit(1);
            results.push({
              ...b,
              blockedAt: b.blockedAt.toISOString(),
              wroteAfterBounce: Boolean(wroteAfter),
            });
          }
          return results;
        })(),
    activeOwners,
    activeStaff: activeStaffRows,
    reversibleMerges: reversibleMergeRows
      .filter((m) => m.reversibleUntil > new Date())
      .map((m) => ({
        id: m.id,
        mergedAt: m.mergedAt.toISOString(),
        reversibleUntil: m.reversibleUntil.toISOString(),
        mergedByName: m.mergedByName ?? "Staff",
      })),
    pendingMergeTargetIds: pendingMergeReqRows.map((r) =>
      r.sourceFamilyId === family.id ? r.targetFamilyId : r.sourceFamilyId
    ),
    lostReasons: lostReasonRows,
    gradeOptions: gradeOptionRows,
    intakeOptions: intakeOptionRows,
    canMoveBackward:
      actor.role === "super_admin" || actor.role === "head_of_admissions",
  };
}

export async function logFamilyActivity(
  params: {
    familyId: string;
    type: "call" | "note" | "meeting";
    summary: string;
    body?: string;
    outcome?: string;
    applicationId?: string | null;
  },
  actor: SessionUser
) {
  const { family, permissions } = await evaluateFamilyAccess(
    params.familyId,
    actor
  );
  if (!permissions.canLogActivity) {
    throw new ForbiddenError("You cannot log calls or notes on this family.");
  }

  const now = new Date();
  const dbActivityType = params.type === "meeting" ? "visit" : params.type;
  const normalizedOutcome = params.outcome?.trim() || null;

  if (params.type === "call") {
    if (
      !normalizedOutcome ||
      !(VALID_CALL_OUTCOMES as readonly string[]).includes(normalizedOutcome)
    ) {
      throw new Error(
        "Choose a valid call outcome (Answered, No answer, Busy, or Wrong number)."
      );
    }
  }

  const created = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(activities)
      .values({
        familyId: family.id,
        applicationId: params.applicationId ?? null,
        type: dbActivityType,
        direction: params.type === "call" ? "outbound" : "internal",
        summary: params.summary.trim(),
        body: params.body?.trim() || null,
        outcome: normalizedOutcome,
        createdBy: actor.id,
        createdAt: now,
      })
      .returning();

    await tx
      .update(families)
      .set({ updatedAt: now })
      .where(eq(families.id, family.id));

    await recordHumanActivityAndMaybeStopClock(tx, {
      familyId: family.id,
      applicationId: params.applicationId ?? null,
      activityType: params.type,
      outcome: normalizedOutcome,
      now,
    });

    // Ensure every open or waitlisted application touched by an answered call/meeting
    // still has a dated next step (Item 7).
    if (
      params.type === "meeting" ||
      (params.type === "call" && normalizedOutcome === "answered")
    ) {
      const appsToCheck = await tx
        .select({
          id: applications.id,
          stage: applications.stage,
          ownerId: applications.ownerId,
          childName: children.name,
        })
        .from(applications)
        .innerJoin(children, eq(children.id, applications.childId))
        .where(
          params.applicationId
            ? eq(applications.id, params.applicationId)
            : eq(applications.familyId, family.id)
        );
      for (const a of appsToCheck) {
        await ensureApplicationHasNextStep(tx, {
          applicationId: a.id,
          familyId: family.id,
          childName: a.childName,
          stage: a.stage,
          ownerId: a.ownerId ?? family.ownerId,
          fallbackOwnerId: actor.id,
          now,
        });
      }
    }

    return row;
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: `activity.${params.type}`,
    entityType: "family",
    entityId: family.id,
    afterJson: { activityId: created.id, summary: created.summary },
  });

  // Milestone 6b-2 (Rule 11): Answered call stops all running follow-up sequences for this family
  if (params.type === "call" && normalizedOutcome === "answered") {
    await stopFamilySequences(family.id, {
      reason: "Parent answered a phone call",
      stoppedBy: actor.id,
    });
  }

  return created;
}

export async function completeAndSetNextStep(
  params: {
    familyId: string;
    completeTaskId?: string | null;
    outcome?: string;
    nextTitle: string;
    nextType: "call" | "email" | "meeting" | "other";
    nextDueAt: Date;
    applicationId?: string | null;
  },
  actor: SessionUser
) {
  const { family, permissions } = await evaluateFamilyAccess(
    params.familyId,
    actor
  );
  if (!permissions.canManageTasks) {
    throw new ForbiddenError("You cannot update next steps on this family.");
  }

  if (!params.nextTitle.trim()) {
    throw new Error("Enter the next step before closing.");
  }
  if (Number.isNaN(params.nextDueAt.getTime())) {
    throw new Error("Choose a valid date and time for the next step.");
  }
  if (params.nextDueAt.getTime() < Date.now()) {
    throw new Error("Next step date and time must be in the future.");
  }

  // Pick application to link to
  let appId = params.applicationId ?? null;
  if (!appId) {
    const [firstApp] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.familyId, family.id))
      .orderBy(asc(applications.createdAt))
      .limit(1);
    appId = firstApp?.id ?? null;
  }
  if (!appId) {
    throw new Error("This family has no application to attach a next step to.");
  }

  const now = new Date();
  const taskOwnerId = family.ownerId ?? actor.id;

  const result = await db.transaction(async (tx) => {
    if (params.completeTaskId) {
      const [doneTask] = await tx
        .update(tasks)
        .set({
          status: "completed",
          outcome: params.outcome?.trim() || "Completed",
          completedAt: now,
        })
        .where(
          and(eq(tasks.id, params.completeTaskId), eq(tasks.familyId, family.id))
        )
        .returning();

      if (doneTask) {
        await tx.insert(activities).values({
          familyId: family.id,
          applicationId: doneTask.applicationId,
          type: "note",
          direction: "internal",
          summary: `Completed: ${doneTask.title}`,
          body: params.outcome?.trim() || null,
          createdBy: actor.id,
          createdAt: now,
        });
      }
    }

    const [createdTask] = await tx
      .insert(tasks)
      .values({
        familyId: family.id,
        applicationId: appId!,
        type: params.nextType,
        title: params.nextTitle.trim(),
        dueAt: params.nextDueAt,
        ownerId: taskOwnerId,
        status: "open",
      })
      .returning();

    await tx
      .update(families)
      .set({ updatedAt: now })
      .where(eq(families.id, family.id));

    return createdTask;
  });

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "task.set_next_step",
    entityType: "family",
    entityId: family.id,
    afterJson: {
      completedTaskId: params.completeTaskId ?? null,
      newTaskId: result.id,
      title: result.title,
      dueAt: result.dueAt.toISOString(),
    },
  });

  return result;
}

export async function changeFamilyOwner(
  params: {
    familyId: string;
    newOwnerId: string;
    handoverNote: string;
  },
  actor: SessionUser
) {
  const { family, permissions } = await evaluateFamilyAccess(
    params.familyId,
    actor
  );
  if (!permissions.canChangeOwner) {
    throw new ForbiddenError("Only Head of Admissions or Super Admin can change owner.");
  }

  const note = params.handoverNote.trim();
  if (note.length < 3) {
    throw new Error("A handover note is required when changing owner.");
  }

  const [newOwner] = await db
    .select()
    .from(users)
    .where(
      and(
        eq(users.id, params.newOwnerId),
        eq(users.status, "active"),
        inArray(users.role, [...OWNER_ELIGIBLE_ROLES])
      )
    )
    .limit(1);

  if (!newOwner) {
    throw new Error(
      "The new owner must be an active Admissions Officer, Head of Admissions, or Super Admin."
    );
  }

  const prevOwnerId = family.ownerId;
  let prevOwnerName = "Unassigned";
  if (prevOwnerId) {
    const [prevRow] = await db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, prevOwnerId))
      .limit(1);
    if (prevRow?.name) prevOwnerName = prevRow.name;
  }

  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(families)
      .set({ ownerId: newOwner.id, updatedAt: now })
      .where(eq(families.id, family.id));

    await tx
      .update(applications)
      .set({ ownerId: newOwner.id, updatedAt: now })
      .where(eq(applications.familyId, family.id));

    await tx
      .update(tasks)
      .set({ ownerId: newOwner.id })
      .where(and(eq(tasks.familyId, family.id), eq(tasks.status, "open")));

    await tx.insert(handoverNotes).values({
      familyId: family.id,
      fromOwnerId: prevOwnerId,
      toOwnerId: newOwner.id,
      note,
      createdBy: actor.id,
    });

    await tx.insert(activities).values({
      familyId: family.id,
      type: "handover",
      direction: "internal",
      summary: `Owner changed from ${prevOwnerName} to ${newOwner.name}`,
      body: `Handover note: ${note}`,
      createdBy: actor.id,
      createdAt: now,
    });
  });

  // Item 8: Waiting messages follow the family when owner changes
  await syncWaitingMessagesOwner([family.id], newOwner.id);
  await syncInboundEmailsOwner([family.id], newOwner.id);
  await syncSequencesOwner([family.id], newOwner.id);

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "family.owner_change",
    entityType: "family",
    entityId: family.id,
    beforeJson: { ownerId: prevOwnerId },
    afterJson: { ownerId: newOwner.id, newOwnerName: newOwner.name, handoverNote: note },
  });

  return { newOwnerId: newOwner.id, newOwnerName: newOwner.name };
}

export async function upsertFamilyGuardian(
  params: {
    familyId: string;
    guardianId?: string | null;
    name: string;
    relationship: string;
    phonePrimary: string;
    email?: string | null;
    estate?: string | null;
    preferredChannel?: string | null;
    preferredLanguage?: "en" | "sw";
    preferredTimeNote?: string | null;
  },
  actor: SessionUser
): Promise<{
  guardian: typeof guardians.$inferSelect;
  possibleMatches: PossibleFamilyMatch[];
}> {
  const { family, permissions } = await evaluateFamilyAccess(
    params.familyId,
    actor
  );
  if (!permissions.canEdit) {
    throw new ForbiddenError("You cannot edit guardians on this family.");
  }

  const normalisedPhone = normaliseKenyanPhone(params.phonePrimary);
  if (!normalisedPhone) {
    throw new Error("Enter a valid Kenyan phone number (for example 0700 000 318).");
  }

  const email = params.email?.trim().toLowerCase() || null;
  const preferredChannel = params.preferredChannel?.trim() || "telephone";
  const preferredLanguage = params.preferredLanguage === "sw" ? "sw" : "en";

  // Run duplicate check on phone/email and flag matches — NEVER merge silently
  const allMatches = await findPossibleMatches({
    phone: normalisedPhone,
    email: email ?? undefined,
    viewerRole: actor.role,
  });
  const possibleMatches = allMatches.filter((m) => m.familyId !== family.id);

  let saved: typeof guardians.$inferSelect;
  const now = new Date();

  if (params.guardianId) {
    const [before] = await db
      .select()
      .from(guardians)
      .where(
        and(eq(guardians.id, params.guardianId), eq(guardians.familyId, family.id))
      )
      .limit(1);
    if (!before) throw new NotFoundError("Guardian not found.");

    const [updated] = await db
      .update(guardians)
      .set({
        name: params.name.trim(),
        relationship: params.relationship.trim() || "Parent",
        phonePrimary: normalisedPhone,
        email,
        estate: params.estate?.trim() || null,
        preferredChannel,
        preferredLanguage,
        preferredTimeNote: params.preferredTimeNote?.trim() || null,
        updatedAt: now,
      })
      .where(eq(guardians.id, before.id))
      .returning();
    saved = updated;

    await db.insert(activities).values({
      familyId: family.id,
      type: "system",
      direction: "internal",
      summary: `Guardian edited: ${saved.name}`,
      body: `${saved.relationship} · ${saved.phonePrimary}${saved.email ? ` · ${saved.email}` : ""}`,
      createdBy: actor.id,
      createdAt: now,
    });

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "guardian.update",
      entityType: "guardian",
      entityId: saved.id,
      beforeJson: {
        phonePrimary: before.phonePrimary,
        email: before.email,
        preferredChannel: before.preferredChannel,
        preferredLanguage: before.preferredLanguage,
      },
      afterJson: {
        phonePrimary: saved.phonePrimary,
        email: saved.email,
        preferredChannel: saved.preferredChannel,
        preferredLanguage: saved.preferredLanguage,
        duplicateMatchesFlagged: possibleMatches.length,
      },
    });

    // Fix 3: If guardian email was corrected, replace any open "email bounced" task with "Reply to <parent>"
    if (
      saved.email &&
      saved.email.trim().toLowerCase() !== (before.email ?? "").trim().toLowerCase()
    ) {
      await replaceBounceTasksWithReplyTask(family.id, saved.name, now);
    }
  } else {
    const [inserted] = await db
      .insert(guardians)
      .values({
        familyId: family.id,
        name: params.name.trim(),
        relationship: params.relationship.trim() || "Parent",
        phonePrimary: normalisedPhone,
        email,
        estate: params.estate?.trim() || null,
        preferredChannel,
        preferredLanguage,
        preferredTimeNote: params.preferredTimeNote?.trim() || null,
      })
      .returning();
    saved = inserted;

    await db.insert(activities).values({
      familyId: family.id,
      type: "system",
      direction: "internal",
      summary: `Guardian added: ${saved.name}`,
      body: `${saved.relationship} · ${saved.phonePrimary}${saved.email ? ` · ${saved.email}` : ""}`,
      createdBy: actor.id,
      createdAt: now,
    });

    await logAudit({
      userId: actor.id,
      userEmail: actor.email,
      userRole: actor.role,
      action: "guardian.create",
      entityType: "guardian",
      entityId: saved.id,
      afterJson: {
        familyId: family.id,
        name: saved.name,
        preferredChannel: saved.preferredChannel,
        preferredLanguage: saved.preferredLanguage,
        duplicateMatchesFlagged: possibleMatches.length,
      },
    });
  }

  if (possibleMatches.length > 0) {
    const [latestApp] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.familyId, family.id))
      .orderBy(desc(applications.createdAt))
      .limit(1);
    if (latestApp) {
      await db
        .update(applications)
        .set({
          possibleDuplicateFamilyId: possibleMatches[0].familyId,
          duplicateDismissedAt: null,
          duplicateDismissedBy: null,
          updatedAt: now,
        })
        .where(eq(applications.id, latestApp.id));
    }
  }

  return { guardian: saved, possibleMatches };
}

export async function recordStopAllRequest(
  params: {
    familyId: string;
    guardianId: string;
    note?: string;
  },
  actor: SessionUser
) {
  const { family, permissions } = await evaluateFamilyAccess(
    params.familyId,
    actor
  );
  if (!permissions.canRecordStop) {
    throw new ForbiddenError("You cannot record a stop request on this family.");
  }

  const [guard] = await db
    .select()
    .from(guardians)
    .where(
      and(eq(guardians.id, params.guardianId), eq(guardians.familyId, family.id))
    )
    .limit(1);

  if (!guard) throw new NotFoundError("Guardian not found.");

  const now = new Date();
  const reasonText =
    params.note?.trim() ||
    "Guardian requested to stop all communications from Moi Educational Centre.";

  await db.transaction(async (tx) => {
    await tx
      .update(guardians)
      .set({ optedOutAll: true, optedOutAt: now, updatedAt: now })
      .where(eq(guardians.id, guard.id));

    await tx.insert(consents).values([
      {
        guardianId: guard.id,
        purpose: "admissions_service",
        channel: "staff_recorded",
        wordingVersion: "stop-all-v1",
        wordingText: reasonText,
        action: "withdrawn",
        capturedBy: actor.id,
      },
      {
        guardianId: guard.id,
        purpose: "marketing",
        channel: "staff_recorded",
        wordingVersion: "stop-all-v1",
        wordingText: reasonText,
        action: "withdrawn",
        capturedBy: actor.id,
      },
    ]);

    await tx.insert(activities).values({
      familyId: family.id,
      type: "system",
      direction: "internal",
      summary: `Stop-all request recorded for ${guard.name}`,
      body: reasonText,
      createdBy: actor.id,
      createdAt: now,
    });
  });

  // Item 10: Apply stop-all to email address across duplicate guardians/families & cancel waiting messages
  await syncEmailOptOutOnStaffStop(guard.id, family.id, guard.email);

  await logAudit({
    userId: actor.id,
    userEmail: actor.email,
    userRole: actor.role,
    action: "consent.stop_all",
    entityType: "guardian",
    entityId: guard.id,
    afterJson: { familyId: family.id, optedOutAll: true },
  });

  return { ok: true };
}
