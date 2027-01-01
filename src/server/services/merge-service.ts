import { and, asc, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applicationForms,
  applications,
  assessmentResults,
  children,
  documents,
  families,
  familyMerges,
  grades,
  guardians,
  handoverNotes,
  inboundAttachments,
  inboundEmails,
  intakes,
  mergeRequests,
  outboundMessages,
  sequenceEnrolments,
  socialItems,
  tasks,
  users,
  visits,
} from "@/db/schema";
import { carryOverFlags, type FamilyFlags, removeCarriedFlags } from "@/lib/family-flags";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";

const MERGE_UNDO_DAYS = 30;

export interface MergeSnapshot {
  version: 2;
  sourceFamilyId: string;
  targetFamilyId: string;
  sourceDisplayName: string;
  sourceOwnerId: string | null;
  sourcePrimaryGuardianId: string | null;
  guardianIds: string[];
  childIds: string[];
  applicationIds: string[];
  taskIds: string[];
  activityIds: string[];
  visitIds: string[];
  handoverNoteIds: string[];
  inboundEmailIds?: string[];
  socialItemIds?: string[];
  combinedGuardians: Array<{
    sourceGuardianId: string;
    targetGuardianId: string;
    targetPrevEmail: string | null;
    targetPrevPhoneSecondary: string | null;
  }>;
  propagatedOptOutGuardianIds: string[];
  combinedChildren: Array<{
    sourceChildId: string;
    targetChildId: string;
    repointedApplicationIds: string[];
    repointedAssessmentIds: string[];
  }>;
  supersededApplications: Array<{
    applicationId: string;
    activeApplicationId: string;
    prevStage: string;
    prevClosedAt: string | null;
    prevLostReasonId: string | null;
    prevLostReasonNote: string | null;
    cancelledTaskIds: string[];
    movedVisitIds: string[];
    movedAssessmentIds: string[];
    movedDocuments: Array<{
      docId: string;
      documentTypeId: string;
      prevApplicationId: string;
      prevIsCurrent: boolean;
    }>;
    deactivatedMissingDocIds: string[];
    activePreMergeCurrentDocIds?: Record<string, string>;
    /** The application form, when only the closed application had one. */
    movedFormId?: string | null;
  }>;
  clearedDuplicateFlagAppIds: string[];
  /** Flags and tags the surviving family gained from the merge, taken off again on undo. */
  addedFlags?: FamilyFlags;
  addedTags?: string[];
  remappedSequenceEnrolments?: Array<{
    enrolmentId: string;
    prevGuardianId: string;
  }>;
  remappedSequenceDrafts?: Array<{
    messageId: string;
    prevGuardianId: string;
  }>;
}

export interface CombineGuardianPair {
  sourceGuardianId: string;
  targetGuardianId: string;
}

export interface CombineChildPair {
  sourceChildId: string;
  targetChildId: string;
  keepApplicationByIntake?: Record<string, string>;
}

function normaliseNameForMatch(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

async function isRecordedPossibleMatch(familyA: string, familyB: string): Promise<boolean> {
  const [hit] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        isNull(applications.duplicateDismissedAt),
        or(
          and(
            eq(applications.familyId, familyA),
            eq(applications.possibleDuplicateFamilyId, familyB)
          ),
          and(
            eq(applications.familyId, familyB),
            eq(applications.possibleDuplicateFamilyId, familyA)
          )
        )
      )
    )
    .limit(1);
  return Boolean(hit);
}

async function canActorOpenFamily(familyId: string, actor: SessionUser): Promise<boolean> {
  try {
    await evaluateFamilyAccess(familyId, actor);
    return true;
  } catch {
    return false;
  }
}

async function loadFamilySideSummary(familyId: string) {
  const [fam] = await db
    .select({
      id: families.id,
      displayName: families.displayName,
      status: families.status,
      estate: families.estate,
      ownerId: families.ownerId,
      ownerName: users.name,
      createdAt: families.createdAt,
    })
    .from(families)
    .leftJoin(users, eq(families.ownerId, users.id))
    .where(eq(families.id, familyId))
    .limit(1);

  if (!fam) throw new NotFoundError("Family not found.");

  const [guardRows, childRows, appRows, actRows, taskRows] = await Promise.all([
    db
      .select()
      .from(guardians)
      .where(and(eq(guardians.familyId, familyId), isNull(guardians.mergedIntoGuardianId)))
      .orderBy(asc(guardians.createdAt)),
    db
      .select()
      .from(children)
      .where(and(eq(children.familyId, familyId), isNull(children.mergedIntoChildId)))
      .orderBy(asc(children.createdAt)),
    db
      .select({
        id: applications.id,
        reference: applications.reference,
        childId: applications.childId,
        childName: children.name,
        gradeName: grades.name,
        gradeNotSure: applications.gradeNotSure,
        intakeId: applications.intakeId,
        intakeName: intakes.name,
        intakeNotSure: applications.intakeNotSure,
        stage: applications.stage,
        firstSourceLabel: applications.firstSourceLabel,
        createdAt: applications.createdAt,
      })
      .from(applications)
      .innerJoin(children, eq(applications.childId, children.id))
      .leftJoin(grades, eq(applications.gradeId, grades.id))
      .leftJoin(intakes, eq(applications.intakeId, intakes.id))
      .where(eq(applications.familyId, familyId))
      .orderBy(asc(applications.createdAt)),
    db
      .select({ id: activities.id })
      .from(activities)
      .where(eq(activities.familyId, familyId)),
    db
      .select({ id: tasks.id, title: tasks.title, dueAt: tasks.dueAt })
      .from(tasks)
      .where(and(eq(tasks.familyId, familyId), eq(tasks.status, "open")))
      .orderBy(asc(tasks.dueAt)),
  ]);

  const anyOptedOut = guardRows.some((g) => g.optedOutAll);

  return {
    id: fam.id,
    displayName: fam.displayName,
    status: fam.status,
    estate: fam.estate,
    ownerName: fam.ownerName ?? "Unassigned",
    createdAt: fam.createdAt.toISOString(),
    masked: false,
    anyOptedOut,
    activityCount: actRows.length,
    openTasksCount: taskRows.length,
    guardians: guardRows.map((g) => ({
      id: g.id,
      name: g.name,
      relationship: g.relationship,
      phonePrimary: g.phonePrimary,
      email: g.email,
      optedOutAll: g.optedOutAll,
    })),
    children: childRows.map((c) => ({
      id: c.id,
      name: c.name,
      dateOfBirth: c.dateOfBirth,
      currentSchool: c.currentSchool,
    })),
    applications: appRows.map((a) => ({
      id: a.id,
      reference: a.reference,
      childId: a.childId,
      childName: a.childName,
      gradeName: a.gradeName ?? (a.gradeNotSure ? "Not sure yet" : "Not chosen yet"),
      intakeId: a.intakeId,
      intakeName: a.intakeName ?? (a.intakeNotSure ? "Not sure yet" : "Not chosen yet"),
      stage: a.stage,
      firstSourceLabel: a.firstSourceLabel,
    })),
  };
}

async function loadMaskedFamilySummary(familyId: string) {
  const [fam] = await db
    .select({
      id: families.id,
      status: families.status,
      ownerName: users.name,
      createdAt: families.createdAt,
    })
    .from(families)
    .leftJoin(users, eq(families.ownerId, users.id))
    .where(eq(families.id, familyId))
    .limit(1);

  if (!fam) throw new NotFoundError("Family not found.");

  return {
    id: fam.id,
    displayName: "Existing family on file",
    status: fam.status,
    estate: null,
    ownerName: fam.ownerName ?? "Unassigned",
    createdAt: fam.createdAt.toISOString(),
    masked: true,
    anyOptedOut: false,
    activityCount: 0,
    openTasksCount: 0,
    guardians: [],
    children: [],
    applications: [],
  };
}

/**
 * Side-by-side merge comparison with strict privacy enforcement:
 * - Super Admin & Head of Admissions see both families in full.
 * - Admissions Officer sees both in full ONLY if they can open both families.
 * - If the officer cannot open the other family:
 *     - If it is a recorded possible match -> returns the other family masked ("Existing family on file" + owner).
 *     - Otherwise -> 403 Forbidden.
 */
export async function getMergePreview(params: {
  sourceFamilyId: string;
  targetFamilyId: string;
  actor: SessionUser;
}) {
  if (params.sourceFamilyId === params.targetFamilyId) {
    throw new Error("Choose two different families to compare.");
  }

  const canMerge = hasCapability(params.actor.role, "family.merge");
  const canRequest = hasCapability(params.actor.role, "family.merge_request");
  if (!canMerge && !canRequest) {
    throw new ForbiddenError("You do not have permission to compare or merge families.");
  }

  await evaluateFamilyAccess(params.sourceFamilyId, params.actor);

  let canOpenTarget = canMerge;
  if (!canOpenTarget) {
    canOpenTarget = await canActorOpenFamily(params.targetFamilyId, params.actor);
  }

  if (!canOpenTarget) {
    const recordedMatch = await isRecordedPossibleMatch(
      params.sourceFamilyId,
      params.targetFamilyId
    );
    if (!recordedMatch) {
      throw new ForbiddenError(
        "You can only compare families you can open or a recorded possible match."
      );
    }
  }

  const [source, target, existingPending] = await Promise.all([
    loadFamilySideSummary(params.sourceFamilyId),
    canOpenTarget
      ? loadFamilySideSummary(params.targetFamilyId)
      : loadMaskedFamilySummary(params.targetFamilyId),
    db
      .select({ id: mergeRequests.id })
      .from(mergeRequests)
      .where(
        and(
          eq(mergeRequests.status, "pending"),
          or(
            and(
              eq(mergeRequests.sourceFamilyId, params.sourceFamilyId),
              eq(mergeRequests.targetFamilyId, params.targetFamilyId)
            ),
            and(
              eq(mergeRequests.sourceFamilyId, params.targetFamilyId),
              eq(mergeRequests.targetFamilyId, params.sourceFamilyId)
            )
          )
        )
      )
      .limit(1),
  ]);

  if (source.status !== "active" || target.status !== "active") {
    throw new Error("Both families must be active to merge.");
  }

  const likelyGuardianMatches: Array<{
    sourceGuardianId: string;
    targetGuardianId: string;
    reason: string;
  }> = [];

  const likelyChildMatches: Array<{
    sourceChildId: string;
    targetChildId: string;
    reason: string;
    sameIntakeConflicts: Array<{
      intakeId: string;
      intakeName: string;
      sourceApplication: { id: string; reference: string; stage: string; gradeName: string };
      targetApplication: { id: string; reference: string; stage: string; gradeName: string };
    }>;
  }> = [];

  if (!target.masked) {
    for (const sg of source.guardians) {
      for (const tg of target.guardians) {
        if (sg.phonePrimary && sg.phonePrimary === tg.phonePrimary) {
          likelyGuardianMatches.push({
            sourceGuardianId: sg.id,
            targetGuardianId: tg.id,
            reason: "Same phone number",
          });
        } else if (
          sg.email &&
          tg.email &&
          sg.email.toLowerCase() === tg.email.toLowerCase()
        ) {
          likelyGuardianMatches.push({
            sourceGuardianId: sg.id,
            targetGuardianId: tg.id,
            reason: "Same email address",
          });
        } else if (normaliseNameForMatch(sg.name) === normaliseNameForMatch(tg.name)) {
          likelyGuardianMatches.push({
            sourceGuardianId: sg.id,
            targetGuardianId: tg.id,
            reason: "Same name",
          });
        }
      }
    }

    for (const sc of source.children) {
      for (const tc of target.children) {
        const sameName =
          normaliseNameForMatch(sc.name) === normaliseNameForMatch(tc.name) &&
          !sc.name.toLowerCase().includes("not named yet");
        const sameDob = Boolean(
          sc.dateOfBirth && tc.dateOfBirth && sc.dateOfBirth === tc.dateOfBirth
        );

        if (sameName || sameDob) {
          const sApps = source.applications.filter(
            (a) => a.childId === sc.id && a.stage !== "lost" && a.stage !== "closed_duplicate"
          );
          const tApps = target.applications.filter(
            (a) => a.childId === tc.id && a.stage !== "lost" && a.stage !== "closed_duplicate"
          );
          const conflicts = [];
          for (const sa of sApps) {
            if (!sa.intakeId) continue;
            const ta = tApps.find((x) => x.intakeId === sa.intakeId);
            if (ta) {
              conflicts.push({
                intakeId: sa.intakeId,
                intakeName: sa.intakeName,
                sourceApplication: {
                  id: sa.id,
                  reference: sa.reference,
                  stage: sa.stage,
                  gradeName: sa.gradeName,
                },
                targetApplication: {
                  id: ta.id,
                  reference: ta.reference,
                  stage: ta.stage,
                  gradeName: ta.gradeName,
                },
              });
            }
          }

          likelyChildMatches.push({
            sourceChildId: sc.id,
            targetChildId: tc.id,
            reason:
              sameName && sameDob
                ? "Same name and date of birth"
                : sameName
                  ? "Same name"
                  : "Same date of birth",
            sameIntakeConflicts: conflicts,
          });
        }
      }
    }
  }

  return {
    source,
    target,
    canExecuteMerge: canMerge,
    hasPendingRequest: existingPending.length > 0,
    likelyGuardianMatches,
    likelyChildMatches,
  };
}

/**
 * Officer (or HoA/Admin) requests a merge for review (FAM-06).
 * Enforces:
 * - Same privacy rule as preview (only recorded possible matches or families the user can open).
 * - Only ONE pending merge request per family pair (in either direction).
 */
export async function requestFamilyMerge(params: {
  sourceFamilyId: string;
  targetFamilyId: string;
  reason: string;
  actor: SessionUser;
}) {
  const canMerge = hasCapability(params.actor.role, "family.merge");
  const canRequest = hasCapability(params.actor.role, "family.merge_request") || canMerge;
  if (!canRequest) {
    throw new ForbiddenError("You do not have permission to request a family merge.");
  }
  if (params.sourceFamilyId === params.targetFamilyId) {
    throw new Error("Choose two different families.");
  }
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 3) {
    throw new Error("Enter a short reason for the merge request.");
  }

  await evaluateFamilyAccess(params.sourceFamilyId, params.actor);

  if (!canMerge) {
    const canOpenTarget = await canActorOpenFamily(params.targetFamilyId, params.actor);
    if (!canOpenTarget) {
      const recordedMatch = await isRecordedPossibleMatch(
        params.sourceFamilyId,
        params.targetFamilyId
      );
      if (!recordedMatch) {
        throw new ForbiddenError(
          "You can only request a merge for families you can open or a recorded possible match."
        );
      }
    }
  }

  const [targetFam] = await db
    .select({ id: families.id, displayName: families.displayName, status: families.status })
    .from(families)
    .where(eq(families.id, params.targetFamilyId))
    .limit(1);
  if (!targetFam || targetFam.status !== "active") {
    throw new NotFoundError("Target family not found or not active.");
  }

  // Only allow one pending merge request per pair (either direction)
  const [existingPending] = await db
    .select({ id: mergeRequests.id })
    .from(mergeRequests)
    .where(
      and(
        eq(mergeRequests.status, "pending"),
        or(
          and(
            eq(mergeRequests.sourceFamilyId, params.sourceFamilyId),
            eq(mergeRequests.targetFamilyId, params.targetFamilyId)
          ),
          and(
            eq(mergeRequests.sourceFamilyId, params.targetFamilyId),
            eq(mergeRequests.targetFamilyId, params.sourceFamilyId)
          )
        )
      )
    )
    .limit(1);

  if (existingPending) {
    throw new Error("A merge request for these two families is already pending.");
  }

  const [created] = await db.transaction(async (tx) => {
    const reqRows = await tx
      .insert(mergeRequests)
      .values({
        sourceFamilyId: params.sourceFamilyId,
        targetFamilyId: params.targetFamilyId,
        requestedBy: params.actor.id,
        reason: cleanReason,
        status: "pending",
      })
      .returning();

    await tx.insert(activities).values({
      familyId: params.sourceFamilyId,
      type: "system",
      direction: "internal",
      summary: "Merge requested for review",
      body: cleanReason,
      createdBy: params.actor.id,
    });

    return reqRows;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "family.merge_request",
    entityType: "merge_request",
    entityId: created.id,
    afterJson: {
      sourceFamilyId: params.sourceFamilyId,
      targetFamilyId: params.targetFamilyId,
      reason: cleanReason,
    },
  });

  return created;
}

export async function dismissDuplicateFlag(params: {
  familyId: string;
  applicationId: string;
  actor: SessionUser;
}) {
  const { permissions } = await evaluateFamilyAccess(params.familyId, params.actor);
  if (permissions.isFrontOfficeRestricted || permissions.isUnassignedViewOnly) {
    throw new ForbiddenError("You do not have permission to dismiss duplicate flags.");
  }
  if (
    params.actor.role !== "super_admin" &&
    params.actor.role !== "head_of_admissions" &&
    params.actor.role !== "admissions_officer"
  ) {
    throw new ForbiddenError();
  }

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [app] = await tx
      .update(applications)
      .set({
        duplicateDismissedAt: now,
        duplicateDismissedBy: params.actor.id,
        updatedAt: now,
      })
      .where(
        and(
          eq(applications.id, params.applicationId),
          eq(applications.familyId, params.familyId)
        )
      )
      .returning();

    if (!app) throw new NotFoundError("Application not found.");

    // Close any pending merge request between this family and the dismissed match
    if (app.possibleDuplicateFamilyId) {
      await tx
        .update(mergeRequests)
        .set({
          status: "rejected",
          reviewedBy: params.actor.id,
          reviewedAt: now,
          reviewNote: "Marked as not a match",
        })
        .where(
          and(
            eq(mergeRequests.status, "pending"),
            or(
              and(
                eq(mergeRequests.sourceFamilyId, params.familyId),
                eq(mergeRequests.targetFamilyId, app.possibleDuplicateFamilyId)
              ),
              and(
                eq(mergeRequests.sourceFamilyId, app.possibleDuplicateFamilyId),
                eq(mergeRequests.targetFamilyId, params.familyId)
              )
            )
          )
        );
    }

    await tx.insert(activities).values({
      familyId: params.familyId,
      applicationId: app.id,
      type: "system",
      direction: "internal",
      summary: "Marked possible duplicate as not a match",
      createdBy: params.actor.id,
    });

    return app;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "family.duplicate_dismissed",
    entityType: "application",
    entityId: updated.id,
    afterJson: {
      familyId: params.familyId,
      dismissedPossibleDuplicateFamilyId: updated.possibleDuplicateFamilyId,
    },
  });

  return updated;
}

/**
 * Super Admin or Head of Admissions declines a pending merge request with a reason.
 */
export async function declineMergeRequest(params: {
  requestId: string;
  reason: string;
  actor: SessionUser;
}) {
  if (!hasCapability(params.actor.role, "family.merge")) {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can decline merge requests.");
  }
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 3) {
    throw new Error("Enter a short reason for declining this merge request.");
  }

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [reqRow] = await tx
      .select()
      .from(mergeRequests)
      .where(eq(mergeRequests.id, params.requestId))
      .limit(1);

    if (!reqRow) throw new NotFoundError("Merge request not found.");
    if (reqRow.status !== "pending") {
      throw new Error("This merge request has already been reviewed.");
    }

    const [declined] = await tx
      .update(mergeRequests)
      .set({
        status: "rejected",
        reviewedBy: params.actor.id,
        reviewedAt: now,
        reviewNote: cleanReason,
      })
      .where(eq(mergeRequests.id, reqRow.id))
      .returning();

    await tx.insert(activities).values({
      familyId: reqRow.sourceFamilyId,
      type: "system",
      direction: "internal",
      summary: "Merge request declined",
      body: cleanReason,
      createdBy: params.actor.id,
    });

    return declined;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "family.merge_request_declined",
    entityType: "merge_request",
    entityId: updated.id,
    afterJson: {
      sourceFamilyId: updated.sourceFamilyId,
      targetFamilyId: updated.targetFamilyId,
      reviewNote: cleanReason,
    },
  });

  return updated;
}

export async function listMergesOverview(actor: SessionUser) {
  if (!hasCapability(actor.role, "family.merge")) {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can manage merges.");
  }

  const [reqRows, mergeRows] = await Promise.all([
    db
      .select({
        id: mergeRequests.id,
        sourceFamilyId: mergeRequests.sourceFamilyId,
        targetFamilyId: mergeRequests.targetFamilyId,
        reason: mergeRequests.reason,
        status: mergeRequests.status,
        requestedByName: users.name,
        createdAt: mergeRequests.createdAt,
      })
      .from(mergeRequests)
      .leftJoin(users, eq(mergeRequests.requestedBy, users.id))
      .where(eq(mergeRequests.status, "pending"))
      .orderBy(desc(mergeRequests.createdAt))
      .limit(50),
    db
      .select({
        id: familyMerges.id,
        survivingFamilyId: familyMerges.survivingFamilyId,
        mergedFamilyId: familyMerges.mergedFamilyId,
        mergedByName: users.name,
        mergedAt: familyMerges.mergedAt,
        reversibleUntil: familyMerges.reversibleUntil,
        reversedAt: familyMerges.reversedAt,
      })
      .from(familyMerges)
      .leftJoin(users, eq(familyMerges.mergedBy, users.id))
      .orderBy(desc(familyMerges.mergedAt))
      .limit(30),
  ]);

  const famIds = Array.from(
    new Set([
      ...reqRows.flatMap((r) => [r.sourceFamilyId, r.targetFamilyId]),
      ...mergeRows.flatMap((m) => [m.survivingFamilyId, m.mergedFamilyId]),
    ])
  );
  const famList =
    famIds.length > 0
      ? await db
          .select({ id: families.id, displayName: families.displayName })
          .from(families)
          .where(inArray(families.id, famIds))
      : [];
  const famNameMap = new Map(famList.map((f) => [f.id, f.displayName]));

  return {
    pendingRequests: reqRows.map((r) => ({
      id: r.id,
      sourceFamilyId: r.sourceFamilyId,
      sourceFamilyName: famNameMap.get(r.sourceFamilyId) ?? "Unknown family",
      targetFamilyId: r.targetFamilyId,
      targetFamilyName: famNameMap.get(r.targetFamilyId) ?? "Unknown family",
      reason: r.reason,
      requestedByName: r.requestedByName ?? "Staff",
      createdAt: r.createdAt.toISOString(),
    })),
    recentMerges: mergeRows.map((m) => ({
      id: m.id,
      survivingFamilyId: m.survivingFamilyId,
      survivingFamilyName: famNameMap.get(m.survivingFamilyId) ?? "Unknown family",
      mergedFamilyId: m.mergedFamilyId,
      mergedFamilyName: famNameMap.get(m.mergedFamilyId) ?? "Unknown family",
      mergedByName: m.mergedByName ?? "Staff",
      mergedAt: m.mergedAt.toISOString(),
      reversibleUntil: m.reversibleUntil.toISOString(),
      reversedAt: m.reversedAt ? m.reversedAt.toISOString() : null,
      canUndo: !m.reversedAt && m.reversibleUntil > new Date(),
    })),
  };
}

/**
 * Executes a human-confirmed family merge (Super Admin & Head of Admissions only).
 * - Uses `closed_duplicate` (NOT `lost`) for superseded same-intake applications.
 * - Moves uploaded documents, visits, and assessments from the closed duplicate
 *   application onto the active application (keeping both files if both have the same type).
 * - Cancels open tasks on the closed duplicate application.
 * - Preserves all immutable consents, immutable first sources, and stop-all flags.
 * - Fully reversible for 30 days.
 */
export async function executeFamilyMerge(params: {
  sourceFamilyId: string;
  targetFamilyId: string;
  combineGuardians?: CombineGuardianPair[];
  combineChildren?: CombineChildPair[];
  mergeRequestId?: string;
  actor: SessionUser;
}) {
  if (!hasCapability(params.actor.role, "family.merge")) {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can merge families.");
  }
  if (params.sourceFamilyId === params.targetFamilyId) {
    throw new Error("Source and target families must be different.");
  }

  const now = new Date();
  const reversibleUntil = new Date(now.getTime() + MERGE_UNDO_DAYS * 24 * 60 * 60 * 1000);

  const mergeRecord = await db.transaction(async (tx) => {
    const [srcFam] = await tx
      .select()
      .from(families)
      .where(eq(families.id, params.sourceFamilyId))
      .limit(1);
    const [tgtFam] = await tx
      .select()
      .from(families)
      .where(eq(families.id, params.targetFamilyId))
      .limit(1);

    if (!srcFam || !tgtFam) throw new NotFoundError("Family not found.");
    if (srcFam.status !== "active" || tgtFam.status !== "active") {
      throw new Error("Both families must be active to merge.");
    }

    const [
      srcGuards,
      tgtGuards,
      srcChildren,
      tgtChildren,
      srcApps,
      tgtApps,
      srcTasks,
      srcActivities,
      srcVisits,
      srcHandovers,
    ] = await Promise.all([
      tx.select().from(guardians).where(eq(guardians.familyId, srcFam.id)),
      tx.select().from(guardians).where(eq(guardians.familyId, tgtFam.id)),
      tx.select().from(children).where(eq(children.familyId, srcFam.id)),
      tx.select().from(children).where(eq(children.familyId, tgtFam.id)),
      tx.select().from(applications).where(eq(applications.familyId, srcFam.id)),
      tx.select().from(applications).where(eq(applications.familyId, tgtFam.id)),
      tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.familyId, srcFam.id)),
      tx.select({ id: activities.id }).from(activities).where(eq(activities.familyId, srcFam.id)),
      tx.select({ id: visits.id }).from(visits).where(eq(visits.familyId, srcFam.id)),
      tx
        .select({ id: handoverNotes.id })
        .from(handoverNotes)
        .where(eq(handoverNotes.familyId, srcFam.id)),
    ]);

    const snapshot: MergeSnapshot = {
      version: 2,
      sourceFamilyId: srcFam.id,
      targetFamilyId: tgtFam.id,
      sourceDisplayName: srcFam.displayName,
      sourceOwnerId: srcFam.ownerId,
      sourcePrimaryGuardianId: srcFam.primaryGuardianId,
      guardianIds: srcGuards.map((g) => g.id),
      childIds: srcChildren.map((c) => c.id),
      applicationIds: srcApps.map((a) => a.id),
      taskIds: srcTasks.map((t) => t.id),
      activityIds: srcActivities.map((a) => a.id),
      visitIds: srcVisits.map((v) => v.id),
      handoverNoteIds: srcHandovers.map((h) => h.id),
      combinedGuardians: [],
      propagatedOptOutGuardianIds: [],
      combinedChildren: [],
      supersededApplications: [],
      clearedDuplicateFlagAppIds: [],
    };

    // 1. Move all source records to target family
    if (snapshot.guardianIds.length > 0) {
      await tx
        .update(guardians)
        .set({ familyId: tgtFam.id, updatedAt: now })
        .where(inArray(guardians.id, snapshot.guardianIds));
    }
    if (snapshot.childIds.length > 0) {
      await tx
        .update(children)
        .set({ familyId: tgtFam.id, updatedAt: now })
        .where(inArray(children.id, snapshot.childIds));
    }
    if (snapshot.applicationIds.length > 0) {
      await tx
        .update(applications)
        .set({ familyId: tgtFam.id, ownerId: tgtFam.ownerId, updatedAt: now })
        .where(inArray(applications.id, snapshot.applicationIds));
    }
    if (snapshot.taskIds.length > 0) {
      await tx
        .update(tasks)
        .set({ familyId: tgtFam.id })
        .where(inArray(tasks.id, snapshot.taskIds));
      if (tgtFam.ownerId) {
        await tx
          .update(tasks)
          .set({ ownerId: tgtFam.ownerId })
          .where(and(inArray(tasks.id, snapshot.taskIds), eq(tasks.status, "open")));
      }
    }
    if (snapshot.activityIds.length > 0) {
      await tx
        .update(activities)
        .set({ familyId: tgtFam.id })
        .where(inArray(activities.id, snapshot.activityIds));
    }
    if (snapshot.visitIds.length > 0) {
      await tx
        .update(visits)
        .set({ familyId: tgtFam.id })
        .where(inArray(visits.id, snapshot.visitIds));
    }
    if (snapshot.handoverNoteIds.length > 0) {
      await tx
        .update(handoverNotes)
        .set({ familyId: tgtFam.id })
        .where(inArray(handoverNotes.id, snapshot.handoverNoteIds));
    }

    // 2. Apply explicitly confirmed guardian combinations
    const srcGuardMap = new Map(srcGuards.map((g) => [g.id, g]));
    const tgtGuardMap = new Map(tgtGuards.map((g) => [g.id, g]));
    for (const pair of params.combineGuardians ?? []) {
      const sg = srcGuardMap.get(pair.sourceGuardianId);
      const tg = tgtGuardMap.get(pair.targetGuardianId);
      if (!sg || !tg) throw new Error("Invalid guardian combination pair.");

      snapshot.combinedGuardians.push({
        sourceGuardianId: sg.id,
        targetGuardianId: tg.id,
        targetPrevEmail: tg.email,
        targetPrevPhoneSecondary: tg.phoneSecondary,
      });

      await tx
        .update(guardians)
        .set({ mergedIntoGuardianId: tg.id, updatedAt: now })
        .where(eq(guardians.id, sg.id));

      const nextEmail = tg.email ?? sg.email;
      const nextPhoneSecondary =
        tg.phoneSecondary ??
        (sg.phonePrimary && sg.phonePrimary !== tg.phonePrimary
          ? sg.phonePrimary
          : sg.phoneSecondary);

      await tx
        .update(guardians)
        .set({
          email: nextEmail,
          phoneSecondary: nextPhoneSecondary,
          updatedAt: now,
        })
        .where(eq(guardians.id, tg.id));
    }

    // 3. Enforce stop-all opt-out across merged family if any guardian opted out
    const allGuardians = [...srcGuards, ...tgtGuards];
    const optedOutGuardians = allGuardians.filter((g) => g.optedOutAll);
    if (optedOutGuardians.length > 0) {
      const earliestOptOut = optedOutGuardians.reduce<Date>((acc, g) => {
        const dt = g.optedOutAt ?? now;
        return dt < acc ? dt : acc;
      }, optedOutGuardians[0].optedOutAt ?? now);

      const toPropagate = allGuardians.filter((g) => !g.optedOutAll).map((g) => g.id);
      if (toPropagate.length > 0) {
        snapshot.propagatedOptOutGuardianIds = toPropagate;
        await tx
          .update(guardians)
          .set({ optedOutAll: true, optedOutAt: earliestOptOut, updatedAt: now })
          .where(inArray(guardians.id, toPropagate));
      }
    }

    // 4. Apply explicitly confirmed child combinations + same-intake resolution
    const srcChildMap = new Map(srcChildren.map((c) => [c.id, c]));
    const tgtChildMap = new Map(tgtChildren.map((c) => [c.id, c]));
    for (const pair of params.combineChildren ?? []) {
      const sc = srcChildMap.get(pair.sourceChildId);
      const tc = tgtChildMap.get(pair.targetChildId);
      if (!sc || !tc) throw new Error("Invalid child combination pair.");

      const childSrcApps = srcApps.filter((a) => a.childId === sc.id);
      const childTgtApps = tgtApps.filter((a) => a.childId === tc.id);

      for (const sa of childSrcApps) {
        if (!sa.intakeId || sa.stage === "lost" || sa.stage === "closed_duplicate") continue;
        const ta = childTgtApps.find(
          (x) => x.intakeId === sa.intakeId && x.stage !== "lost" && x.stage !== "closed_duplicate"
        );
        if (ta) {
          const chosenActiveId = pair.keepApplicationByIntake?.[sa.intakeId];
          if (chosenActiveId !== sa.id && chosenActiveId !== ta.id) {
            throw new Error(
              `Choose which application stays active for ${sc.name} in the same intake.`
            );
          }
          const activeApp = chosenActiveId === sa.id ? sa : ta;
          const superseded = chosenActiveId === sa.id ? ta : sa;

          // Mark superseded application as closed_duplicate (NOT lost!)
          await tx
            .update(applications)
            .set({
              stage: "closed_duplicate",
              closedAt: now,
              lostReasonNote: "Closed as duplicate during family merge",
              updatedAt: now,
            })
            .where(eq(applications.id, superseded.id));

          // Cancel open tasks on the closed duplicate application
          const openDupTasks = await tx
            .select({ id: tasks.id })
            .from(tasks)
            .where(and(eq(tasks.applicationId, superseded.id), eq(tasks.status, "open")));
          const cancelledTaskIds = openDupTasks.map((t) => t.id);
          if (cancelledTaskIds.length > 0) {
            await tx
              .update(tasks)
              .set({ status: "cancelled" })
              .where(inArray(tasks.id, cancelledTaskIds));
          }

          // Milestone 6b-2 (Rule 15 & Fix 3): Stop any active sequence on the closed duplicate application,
          // cancel its waiting drafts (never restarted on undo), and record in family history.
          const dupActiveSeqs = await tx
            .select({
              id: sequenceEnrolments.id,
              sequenceName: sequenceEnrolments.sequenceName,
            })
            .from(sequenceEnrolments)
            .where(
              and(
                eq(sequenceEnrolments.applicationId, superseded.id),
                eq(sequenceEnrolments.status, "active")
              )
            );
          if (dupActiveSeqs.length > 0) {
            const dupSeqIds = dupActiveSeqs.map((s) => s.id);
            await tx
              .update(sequenceEnrolments)
              .set({
                status: "stopped",
                stopReason: "Families were merged",
                stoppedAt: now,
                stoppedBy: params.actor.id,
                nextStepAt: null,
                updatedAt: now,
              })
              .where(inArray(sequenceEnrolments.id, dupSeqIds));
            await tx
              .update(outboundMessages)
              .set({
                status: "cancelled",
                cancelledAt: now,
                cancelReason: "Families were merged",
                nextRetryAt: null,
                updatedAt: now,
              })
              .where(
                and(
                  inArray(outboundMessages.sequenceEnrolmentId, dupSeqIds),
                  inArray(outboundMessages.status, [
                    "draft",
                    "queued",
                    "scheduled",
                    "held_quiet_hours",
                    "failed",
                  ])
                )
              );
            for (const s of dupActiveSeqs) {
              await tx.insert(activities).values({
                familyId: tgtFam.id,
                applicationId: superseded.id,
                type: "system",
                direction: "internal",
                summary: `Stopped follow-up sequence: ${s.sequenceName}`,
                body: "Reason: Families were merged.",
                createdBy: params.actor.id,
                createdAt: now,
              });
            }
          }

          // Move visits from superseded -> active application
          const supVisits = await tx
            .select({ id: visits.id })
            .from(visits)
            .where(eq(visits.applicationId, superseded.id));
          const movedVisitIds = supVisits.map((v) => v.id);
          if (movedVisitIds.length > 0) {
            await tx
              .update(visits)
              .set({ applicationId: activeApp.id })
              .where(inArray(visits.id, movedVisitIds));
          }

          // Move assessments from superseded -> active application
          const supAssessments = await tx
            .select({ id: assessmentResults.id })
            .from(assessmentResults)
            .where(eq(assessmentResults.applicationId, superseded.id));
          const movedAssessmentIds = supAssessments.map((a) => a.id);
          if (movedAssessmentIds.length > 0) {
            await tx
              .update(assessmentResults)
              .set({ applicationId: activeApp.id })
              .where(inArray(assessmentResults.id, movedAssessmentIds));
          }

          // Move uploaded documents from superseded -> active application
          // If both apps have an uploaded file for the same doc type, keep BOTH files
          // (activeApp's remains current; superseded's stays attached as isCurrent=false so staff can switch)
          const supUploadedDocs = await tx
            .select()
            .from(documents)
            .where(
              and(
                eq(documents.applicationId, superseded.id),
                isNotNull(documents.storagePath)
              )
            );
          const activeCurrentDocs = await tx
            .select()
            .from(documents)
            .where(and(eq(documents.applicationId, activeApp.id), eq(documents.isCurrent, true)));

          const movedDocuments: Array<{
            docId: string;
            documentTypeId: string;
            prevApplicationId: string;
            prevIsCurrent: boolean;
          }> = [];
          const deactivatedMissingDocIds: string[] = [];
          const activePreMergeCurrentDocIds: Record<string, string> = {};

          for (const activeDoc of activeCurrentDocs) {
            if (activeDoc.storagePath) {
              activePreMergeCurrentDocIds[activeDoc.documentTypeId] = activeDoc.id;
            }
          }

          for (const sDoc of supUploadedDocs) {
            const activeSlot = activeCurrentDocs.find(
              (d) => d.documentTypeId === sDoc.documentTypeId
            );
            let nextIsCurrent = sDoc.isCurrent;

            if (activeSlot && !activeSlot.storagePath) {
              // Active slot was an empty "missing" placeholder -> deactivate it BEFORE moving
              if (sDoc.isCurrent) {
                await tx
                  .update(documents)
                  .set({ isCurrent: false, updatedAt: now })
                  .where(eq(documents.id, activeSlot.id));
                deactivatedMissingDocIds.push(activeSlot.id);
                nextIsCurrent = true;
              }
            } else if (activeSlot && activeSlot.storagePath) {
              // Both applications have an uploaded file for this type -> keep both!
              nextIsCurrent = false;
            }

            await tx
              .update(documents)
              .set({
                applicationId: activeApp.id,
                isCurrent: nextIsCurrent,
                updatedAt: now,
              })
              .where(eq(documents.id, sDoc.id));

            movedDocuments.push({
              docId: sDoc.id,
              documentTypeId: sDoc.documentTypeId,
              prevApplicationId: superseded.id,
              prevIsCurrent: sDoc.isCurrent,
            });
          }

          // Move the application form, so the family's link and answers carry on.
          // If both applications have one, each keeps its own and the closed one stops taking answers.
          const formRows = await tx
            .select({ id: applicationForms.id, applicationId: applicationForms.applicationId })
            .from(applicationForms)
            .where(inArray(applicationForms.applicationId, [superseded.id, activeApp.id]));
          const movedFormId =
            formRows.length === 1 && formRows[0].applicationId === superseded.id
              ? formRows[0].id
              : null;
          if (movedFormId) {
            await tx
              .update(applicationForms)
              .set({ applicationId: activeApp.id, updatedAt: now })
              .where(eq(applicationForms.id, movedFormId));
          }

          snapshot.supersededApplications.push({
            applicationId: superseded.id,
            activeApplicationId: activeApp.id,
            prevStage: superseded.stage,
            prevClosedAt: superseded.closedAt ? superseded.closedAt.toISOString() : null,
            prevLostReasonId: superseded.lostReasonId,
            prevLostReasonNote: superseded.lostReasonNote,
            cancelledTaskIds,
            movedVisitIds,
            movedAssessmentIds,
            movedDocuments,
            deactivatedMissingDocIds,
            activePreMergeCurrentDocIds,
            movedFormId,
          });
        }
      }

      const repointedAppIds = childSrcApps.map((a) => a.id);
      if (repointedAppIds.length > 0) {
        await tx
          .update(applications)
          .set({ childId: tc.id, updatedAt: now })
          .where(inArray(applications.id, repointedAppIds));
      }

      const srcAssessments = await tx
        .select({ id: assessmentResults.id })
        .from(assessmentResults)
        .where(eq(assessmentResults.childId, sc.id));
      const repointedAssessmentIds = srcAssessments.map((a) => a.id);
      if (repointedAssessmentIds.length > 0) {
        await tx
          .update(assessmentResults)
          .set({ childId: tc.id })
          .where(inArray(assessmentResults.id, repointedAssessmentIds));
      }

      await tx
        .update(children)
        .set({ mergedIntoChildId: tc.id, updatedAt: now })
        .where(eq(children.id, sc.id));

      snapshot.combinedChildren.push({
        sourceChildId: sc.id,
        targetChildId: tc.id,
        repointedApplicationIds: repointedAppIds,
        repointedAssessmentIds,
      });
    }

    // 5. Record & clear duplicate flags pointing between the merged families (restored on undo!)
    const flagsToClear = await tx
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.familyId, tgtFam.id),
          isNull(applications.duplicateDismissedAt),
          or(
            eq(applications.possibleDuplicateFamilyId, srcFam.id),
            eq(applications.possibleDuplicateFamilyId, tgtFam.id)
          )
        )
      );
    snapshot.clearedDuplicateFlagAppIds = flagsToClear.map((a) => a.id);
    if (snapshot.clearedDuplicateFlagAppIds.length > 0) {
      await tx
        .update(applications)
        .set({ duplicateDismissedAt: now, duplicateDismissedBy: params.actor.id })
        .where(inArray(applications.id, snapshot.clearedDuplicateFlagAppIds));
    }

    // Item 8: Waiting outbound messages follow the merged family and adopt surviving owner
    await tx
      .update(outboundMessages)
      .set({
        familyId: tgtFam.id,
        ownerId: tgtFam.ownerId,
        updatedAt: now,
      })
      .where(
        and(
          eq(outboundMessages.familyId, srcFam.id),
          inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"])
        )
      );

    // 6b-1a Item 12: Incoming emails follow the merged family and adopt surviving owner
    const srcInbound = await tx
      .select({ id: inboundEmails.id })
      .from(inboundEmails)
      .where(eq(inboundEmails.familyId, srcFam.id));
    snapshot.inboundEmailIds = srcInbound.map((r) => r.id);
    if (snapshot.inboundEmailIds.length > 0) {
      await tx
        .update(inboundEmails)
        .set({
          familyId: tgtFam.id,
          ownerId: tgtFam.ownerId,
          updatedAt: now,
        })
        .where(inArray(inboundEmails.id, snapshot.inboundEmailIds));
      await tx
        .update(inboundAttachments)
        .set({ familyId: tgtFam.id })
        .where(inArray(inboundAttachments.inboundEmailId, snapshot.inboundEmailIds));
    }

    // Social media items follow the merged family, so the same account is still recognised
    const movedSocial = await tx
      .update(socialItems)
      .set({ familyId: tgtFam.id, updatedAt: now })
      .where(eq(socialItems.familyId, srcFam.id))
      .returning({ id: socialItems.id });
    snapshot.socialItemIds = movedSocial.map((r) => r.id);

    // Flags and tags the surviving family does not have yet come across too
    const carried = carryOverFlags(srcFam, tgtFam);
    snapshot.addedFlags = carried.addedFlags;
    snapshot.addedTags = carried.addedTags;

    // Milestone 6b-2 (Rule 15): Move remaining active sequences on source family to surviving family & owner
    if (snapshot.applicationIds.length > 0) {
      await tx
        .update(sequenceEnrolments)
        .set({
          familyId: tgtFam.id,
          ownerId: tgtFam.ownerId ?? null,
          updatedAt: now,
        })
        .where(
          and(
            inArray(sequenceEnrolments.applicationId, snapshot.applicationIds),
            eq(sequenceEnrolments.status, "active")
          )
        );
      // If a guardian was combined into a surviving guardian, remap active sequence guardianId
      // and any waiting drafts from those sequences, recording the original guardianId in the snapshot.
      const remappedEnrolments: Array<{ enrolmentId: string; prevGuardianId: string }> = [];
      const remappedDrafts: Array<{ messageId: string; prevGuardianId: string }> = [];
      for (const cg of snapshot.combinedGuardians) {
        const toRemap = await tx
          .select({ id: sequenceEnrolments.id })
          .from(sequenceEnrolments)
          .where(
            and(
              eq(sequenceEnrolments.guardianId, cg.sourceGuardianId),
              eq(sequenceEnrolments.status, "active")
            )
          );
        if (toRemap.length > 0) {
          const remapIds = toRemap.map((r) => r.id);
          for (const r of toRemap) {
            remappedEnrolments.push({
              enrolmentId: r.id,
              prevGuardianId: cg.sourceGuardianId,
            });
          }
          await tx
            .update(sequenceEnrolments)
            .set({ guardianId: cg.targetGuardianId, updatedAt: now })
            .where(inArray(sequenceEnrolments.id, remapIds));

          const waitingSeqDrafts = await tx
            .select({ id: outboundMessages.id })
            .from(outboundMessages)
            .where(
              and(
                inArray(outboundMessages.sequenceEnrolmentId, remapIds),
                eq(outboundMessages.guardianId, cg.sourceGuardianId),
                inArray(outboundMessages.status, [
                  "draft",
                  "queued",
                  "scheduled",
                  "held_quiet_hours",
                  "failed",
                ])
              )
            );
          if (waitingSeqDrafts.length > 0) {
            const draftIds = waitingSeqDrafts.map((m) => m.id);
            for (const m of waitingSeqDrafts) {
              remappedDrafts.push({
                messageId: m.id,
                prevGuardianId: cg.sourceGuardianId,
              });
            }
            await tx
              .update(outboundMessages)
              .set({ guardianId: cg.targetGuardianId, updatedAt: now })
              .where(inArray(outboundMessages.id, draftIds));
          }
        }
      }
      if (remappedEnrolments.length > 0) {
        snapshot.remappedSequenceEnrolments = remappedEnrolments;
      }
      if (remappedDrafts.length > 0) {
        snapshot.remappedSequenceDrafts = remappedDrafts;
      }
    }

    // 6. Mark source family merged and record family_merges snapshot
    await tx
      .update(families)
      .set({ status: "merged", updatedAt: now })
      .where(eq(families.id, srcFam.id));

    await tx
      .update(families)
      .set({
        flags: { ...tgtFam.flags, ...carried.addedFlags },
        tags: [...tgtFam.tags, ...carried.addedTags],
        updatedAt: now,
      })
      .where(eq(families.id, tgtFam.id));

    const [mergeRow] = await tx
      .insert(familyMerges)
      .values({
        survivingFamilyId: tgtFam.id,
        mergedFamilyId: srcFam.id,
        snapshotJson: snapshot,
        mergedBy: params.actor.id,
        mergedAt: now,
        reversibleUntil,
      })
      .returning();

    // Mark any pending merge request between these two families as approved
    await tx
      .update(mergeRequests)
      .set({
        status: "approved",
        reviewedBy: params.actor.id,
        reviewedAt: now,
        mergeId: mergeRow.id,
      })
      .where(
        and(
          eq(mergeRequests.status, "pending"),
          or(
            and(
              eq(mergeRequests.sourceFamilyId, srcFam.id),
              eq(mergeRequests.targetFamilyId, tgtFam.id)
            ),
            and(
              eq(mergeRequests.sourceFamilyId, tgtFam.id),
              eq(mergeRequests.targetFamilyId, srcFam.id)
            )
          )
        )
      );

    // Clearer merge history entry naming guardian and reference for both families
    const srcPrimary =
      srcGuards.find((g) => g.id === srcFam.primaryGuardianId) ?? srcGuards[0];
    const tgtPrimary =
      tgtGuards.find((g) => g.id === tgtFam.primaryGuardianId) ?? tgtGuards[0];
    const srcRef = srcApps[0]?.reference ?? "no ref";
    const tgtRef = tgtApps[0]?.reference ?? "no ref";
    const srcLabel = `${srcFam.displayName} (${[srcPrimary?.name, srcRef].filter(Boolean).join(", ")})`;
    const tgtLabel = `${tgtFam.displayName} (${[tgtPrimary?.name, tgtRef].filter(Boolean).join(", ")})`;

    await tx.insert(activities).values({
      familyId: tgtFam.id,
      type: "system",
      direction: "internal",
      summary: `Merged ${srcLabel} into ${tgtLabel}`,
      body: `Reversible until ${reversibleUntil.toISOString().slice(0, 10)}.`,
      createdBy: params.actor.id,
    });

    return mergeRow;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "family.merge",
    entityType: "family_merge",
    entityId: mergeRecord.id,
    afterJson: {
      survivingFamilyId: params.targetFamilyId,
      mergedFamilyId: params.sourceFamilyId,
      combinedGuardians: params.combineGuardians?.length ?? 0,
      combinedChildren: params.combineChildren?.length ?? 0,
      reversibleUntil: reversibleUntil.toISOString(),
    },
  });

  return mergeRecord;
}

/**
 * Reverses a family merge within its 30-day window (Super Admin & Head of Admissions only).
 * Restores families, guardians, children, superseded applications, tasks, documents,
 * visits, assessments, and possible-match flags. Never clears stop-all opt-outs.
 */
export async function undoFamilyMerge(params: {
  mergeId: string;
  actor: SessionUser;
  now?: Date;
}) {
  if (!hasCapability(params.actor.role, "family.merge")) {
    throw new ForbiddenError("Only Super Admin and Head of Admissions can undo a merge.");
  }

  const now = params.now ?? new Date();

  const result = await db.transaction(async (tx) => {
    const [mergeRow] = await tx
      .select()
      .from(familyMerges)
      .where(eq(familyMerges.id, params.mergeId))
      .limit(1);

    if (!mergeRow) throw new NotFoundError("Merge record not found.");
    if (mergeRow.reversedAt) throw new Error("This merge has already been undone.");
    if (now > mergeRow.reversibleUntil) {
      throw new Error("The 30-day undo window for this merge has expired.");
    }

    const snap = mergeRow.snapshotJson as MergeSnapshot;

    // 1. Restore source family to active
    await tx
      .update(families)
      .set({
        status: "active",
        ownerId: snap.sourceOwnerId,
        primaryGuardianId: snap.sourcePrimaryGuardianId,
        updatedAt: now,
      })
      .where(eq(families.id, snap.sourceFamilyId));

    // 2. Restore superseded applications, their tasks, documents, visits, and assessments
    for (const sup of snap.supersededApplications ?? []) {
      await tx
        .update(applications)
        .set({
          stage: sup.prevStage as typeof applications.$inferInsert.stage,
          closedAt: sup.prevClosedAt ? new Date(sup.prevClosedAt) : null,
          lostReasonId: sup.prevLostReasonId,
          lostReasonNote: sup.prevLostReasonNote,
          updatedAt: now,
        })
        .where(eq(applications.id, sup.applicationId));

      if ((sup.cancelledTaskIds ?? []).length > 0) {
        await tx
          .update(tasks)
          .set({ status: "open" })
          .where(inArray(tasks.id, sup.cancelledTaskIds));
      }

      if ((sup.movedVisitIds ?? []).length > 0) {
        await tx
          .update(visits)
          .set({ applicationId: sup.applicationId })
          .where(inArray(visits.id, sup.movedVisitIds));
      }

      if ((sup.movedAssessmentIds ?? []).length > 0) {
        await tx
          .update(assessmentResults)
          .set({ applicationId: sup.applicationId })
          .where(inArray(assessmentResults.id, sup.movedAssessmentIds));
      }

      if (sup.movedFormId) {
        await tx
          .update(applicationForms)
          .set({ applicationId: sup.applicationId, updatedAt: now })
          .where(eq(applicationForms.id, sup.movedFormId));
      }

      // Restore moved documents cleanly without violating documents_one_current_per_type_idx:
      // 1. Remove any empty "missing" placeholders on sup.applicationId for restored doc types.
      const restoredDocTypeIds = Array.from(
        new Set((sup.movedDocuments ?? []).map((md) => md.documentTypeId).filter(Boolean))
      );
      if (restoredDocTypeIds.length > 0) {
        await tx
          .delete(documents)
          .where(
            and(
              eq(documents.applicationId, sup.applicationId),
              inArray(documents.documentTypeId, restoredDocTypeIds),
              isNull(documents.storagePath)
            )
          );
      }

      // 2. Move each restored doc back to its original application with its exact pre-merge isCurrent
      for (const md of sup.movedDocuments ?? []) {
        await tx
          .update(documents)
          .set({
            applicationId: md.prevApplicationId,
            isCurrent: md.prevIsCurrent,
            updatedAt: now,
          })
          .where(eq(documents.id, md.docId));
      }

      // 3. Reconcile activeApplicationId for every touched document type:
      //    - If a new version was uploaded AFTER the merge, it is already isCurrent=true -> keep it!
      //    - If activeApplicationId lost its isCurrent=true (e.g. "Set as current" was used on a moved doc
      //      or its empty missing slot was deactivated), restore its pre-merge current file (or missing slot).
      for (const docTypeId of restoredDocTypeIds) {
        const [alreadyCurrent] = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(
              eq(documents.applicationId, sup.activeApplicationId),
              eq(documents.documentTypeId, docTypeId),
              eq(documents.isCurrent, true)
            )
          )
          .limit(1);

        if (alreadyCurrent) continue;

        const preMergeDocId = sup.activePreMergeCurrentDocIds?.[docTypeId];
        if (preMergeDocId) {
          const [stillOnActive] = await tx
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.id, preMergeDocId),
                eq(documents.applicationId, sup.activeApplicationId),
                isNotNull(documents.storagePath)
              )
            )
            .limit(1);
          if (stillOnActive) {
            await tx
              .update(documents)
              .set({ isCurrent: true, updatedAt: now })
              .where(eq(documents.id, stillOnActive.id));
            continue;
          }
        }

        // Fallback: promote highest uploaded version still on activeApplicationId
        const [latestUploaded] = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(
            and(
              eq(documents.applicationId, sup.activeApplicationId),
              eq(documents.documentTypeId, docTypeId),
              isNotNull(documents.storagePath)
            )
          )
          .orderBy(desc(documents.version), desc(documents.uploadedAt))
          .limit(1);

        if (latestUploaded) {
          await tx
            .update(documents)
            .set({ isCurrent: true, updatedAt: now })
            .where(eq(documents.id, latestUploaded.id));
          continue;
        }

        // Otherwise restore its deactivated empty missing slot (if one existed)
        if ((sup.deactivatedMissingDocIds ?? []).length > 0) {
          await tx
            .update(documents)
            .set({ isCurrent: true, updatedAt: now })
            .where(
              and(
                inArray(documents.id, sup.deactivatedMissingDocIds),
                eq(documents.documentTypeId, docTypeId)
              )
            );
        }
      }
    }

    // 3. Reverse child combinations
    for (const cc of snap.combinedChildren ?? []) {
      await tx
        .update(children)
        .set({ mergedIntoChildId: null, updatedAt: now })
        .where(eq(children.id, cc.sourceChildId));

      if (cc.repointedApplicationIds.length > 0) {
        await tx
          .update(applications)
          .set({ childId: cc.sourceChildId, updatedAt: now })
          .where(inArray(applications.id, cc.repointedApplicationIds));
      }
      if (cc.repointedAssessmentIds.length > 0) {
        await tx
          .update(assessmentResults)
          .set({ childId: cc.sourceChildId })
          .where(inArray(assessmentResults.id, cc.repointedAssessmentIds));
      }
    }

    // 4. Reverse guardian combinations (never clearing stop-all opt-outs)
    for (const cg of snap.combinedGuardians ?? []) {
      await tx
        .update(guardians)
        .set({ mergedIntoGuardianId: null, updatedAt: now })
        .where(eq(guardians.id, cg.sourceGuardianId));

      await tx
        .update(guardians)
        .set({
          email: cg.targetPrevEmail,
          phoneSecondary: cg.targetPrevPhoneSecondary,
          updatedAt: now,
        })
        .where(eq(guardians.id, cg.targetGuardianId));
    }

    // 5. Move original records back to restored source family
    if (snap.guardianIds.length > 0) {
      await tx
        .update(guardians)
        .set({ familyId: snap.sourceFamilyId, updatedAt: now })
        .where(inArray(guardians.id, snap.guardianIds));
    }
    if (snap.childIds.length > 0) {
      await tx
        .update(children)
        .set({ familyId: snap.sourceFamilyId, updatedAt: now })
        .where(inArray(children.id, snap.childIds));
    }
    const [restoredSrcFam] = await tx
      .select({ ownerId: families.ownerId })
      .from(families)
      .where(eq(families.id, snap.sourceFamilyId))
      .limit(1);
    const srcOwnerId = restoredSrcFam?.ownerId ?? null;

    if (snap.applicationIds.length > 0) {
      await tx
        .update(applications)
        .set({ familyId: snap.sourceFamilyId, ownerId: srcOwnerId, updatedAt: now })
        .where(inArray(applications.id, snap.applicationIds));

      await tx
        .update(activities)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(activities.applicationId, snap.applicationIds));

      await tx
        .update(tasks)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(tasks.applicationId, snap.applicationIds));
      if (srcOwnerId) {
        await tx
          .update(tasks)
          .set({ ownerId: srcOwnerId })
          .where(and(inArray(tasks.applicationId, snap.applicationIds), eq(tasks.status, "open")));
      }

      await tx
        .update(visits)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(visits.applicationId, snap.applicationIds));
    }
    if (snap.taskIds.length > 0) {
      await tx
        .update(tasks)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(tasks.id, snap.taskIds));
      if (srcOwnerId) {
        await tx
          .update(tasks)
          .set({ ownerId: srcOwnerId })
          .where(and(inArray(tasks.id, snap.taskIds), eq(tasks.status, "open")));
      }
    }
    if (snap.activityIds.length > 0) {
      await tx
        .update(activities)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(activities.id, snap.activityIds));
    }
    if (snap.visitIds.length > 0) {
      await tx
        .update(visits)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(visits.id, snap.visitIds));
    }
    if (snap.handoverNoteIds.length > 0) {
      await tx
        .update(handoverNotes)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(handoverNotes.id, snap.handoverNoteIds));
    }

    if (snap.guardianIds.length > 0) {
      await tx
        .update(outboundMessages)
        .set({
          familyId: snap.sourceFamilyId,
          ownerId: srcOwnerId ?? null,
          updatedAt: now,
        })
        .where(
          and(
            eq(outboundMessages.familyId, snap.targetFamilyId),
            inArray(outboundMessages.guardianId, snap.guardianIds),
            inArray(outboundMessages.status, ["draft", "queued", "scheduled", "held_quiet_hours", "failed"])
          )
        );
    }

    if ((snap.inboundEmailIds ?? []).length > 0) {
      await tx
        .update(inboundEmails)
        .set({
          familyId: snap.sourceFamilyId,
          ownerId: srcOwnerId ?? null,
          updatedAt: now,
        })
        .where(inArray(inboundEmails.id, snap.inboundEmailIds!));
      await tx
        .update(inboundAttachments)
        .set({ familyId: snap.sourceFamilyId })
        .where(inArray(inboundAttachments.inboundEmailId, snap.inboundEmailIds!));
    }
    if ((snap.socialItemIds ?? []).length > 0) {
      await tx
        .update(socialItems)
        .set({ familyId: snap.sourceFamilyId, updatedAt: now })
        .where(inArray(socialItems.id, snap.socialItemIds!));
    }

    // Milestone 6b-2 (Rule 15): Move ONLY still-active sequences back to source family;
    // NEVER restart stopped sequences or create duplicate drafts.
    if (snap.applicationIds.length > 0) {
      await tx
        .update(sequenceEnrolments)
        .set({
          familyId: snap.sourceFamilyId,
          ownerId: srcOwnerId ?? null,
          updatedAt: now,
        })
        .where(
          and(
            inArray(sequenceEnrolments.applicationId, snap.applicationIds),
            eq(sequenceEnrolments.status, "active")
          )
        );
    }

    // Restore original guardianId on active sequences whose guardian was remapped during merge
    // (safe for older snapshots that do not have remappedSequenceEnrolments)
    for (const remapped of snap.remappedSequenceEnrolments ?? []) {
      await tx
        .update(sequenceEnrolments)
        .set({
          guardianId: remapped.prevGuardianId,
          updatedAt: now,
        })
        .where(
          and(
            eq(sequenceEnrolments.id, remapped.enrolmentId),
            eq(sequenceEnrolments.status, "active")
          )
        );

      // Also restore any waiting drafts belonging to this sequence enrolment back to the original guardian & family
      await tx
        .update(outboundMessages)
        .set({
          familyId: snap.sourceFamilyId,
          ownerId: srcOwnerId ?? null,
          guardianId: remapped.prevGuardianId,
          updatedAt: now,
        })
        .where(
          and(
            eq(outboundMessages.sequenceEnrolmentId, remapped.enrolmentId),
            inArray(outboundMessages.status, [
              "draft",
              "queued",
              "scheduled",
              "held_quiet_hours",
              "failed",
            ])
          )
        );
    }

    // Restore original guardianId on any waiting sequence drafts explicitly recorded in the snapshot
    for (const remappedDraft of snap.remappedSequenceDrafts ?? []) {
      await tx
        .update(outboundMessages)
        .set({
          familyId: snap.sourceFamilyId,
          ownerId: srcOwnerId ?? null,
          guardianId: remappedDraft.prevGuardianId,
          updatedAt: now,
        })
        .where(
          and(
            eq(outboundMessages.id, remappedDraft.messageId),
            inArray(outboundMessages.status, [
              "draft",
              "queued",
              "scheduled",
              "held_quiet_hours",
              "failed",
            ])
          )
        );
    }

    // 6. Restore possible-match flags so staff can still merge or explicitly dismiss ("Not a match")
    if ((snap.clearedDuplicateFlagAppIds ?? []).length > 0) {
      await tx
        .update(applications)
        .set({ duplicateDismissedAt: null, duplicateDismissedBy: null })
        .where(inArray(applications.id, snap.clearedDuplicateFlagAppIds));
    } else if (snap.applicationIds.length > 0) {
      // Ensure the restored family keeps a possible match pointing to the surviving family
      await tx
        .update(applications)
        .set({
          possibleDuplicateFamilyId: snap.targetFamilyId,
          duplicateDismissedAt: null,
          duplicateDismissedBy: null,
        })
        .where(eq(applications.id, snap.applicationIds[0]));
    }

    const [survivor] = await tx
      .select({ flags: families.flags, tags: families.tags })
      .from(families)
      .where(eq(families.id, snap.targetFamilyId))
      .limit(1);
    if (survivor) {
      await tx
        .update(families)
        .set(removeCarriedFlags(survivor, snap.addedFlags ?? {}, snap.addedTags ?? []))
        .where(eq(families.id, snap.targetFamilyId));
    }

    // 7. Mark merge reversed and note on both timelines
    const [updatedMerge] = await tx
      .update(familyMerges)
      .set({ reversedAt: now, reversedBy: params.actor.id })
      .where(eq(familyMerges.id, mergeRow.id))
      .returning();

    await tx.insert(activities).values([
      {
        familyId: snap.targetFamilyId,
        type: "system",
        direction: "internal",
        summary: `Merge with ${snap.sourceDisplayName} was undone`,
        body: "Original records were restored. Family-level notes added after the merge remain here.",
        createdBy: params.actor.id,
      },
      {
        familyId: snap.sourceFamilyId,
        type: "system",
        direction: "internal",
        summary: "Family restored after merge was undone",
        body: "All original records and application-linked post-merge updates were moved back.",
        createdBy: params.actor.id,
      },
    ]);

    return updatedMerge;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "family.merge_undo",
    entityType: "family_merge",
    entityId: result.id,
    afterJson: {
      survivingFamilyId: result.survivingFamilyId,
      restoredFamilyId: result.mergedFamilyId,
    },
  });

  return result;
}
