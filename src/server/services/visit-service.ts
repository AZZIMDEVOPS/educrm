import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  assessmentResults,
  children,
  users,
  visits,
} from "@/db/schema";
import { formatDateTimeNairobi } from "@/lib/format";
import { VISIT_TYPE_LABELS } from "@/lib/visits";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { recordHumanActivityAndMaybeStopClock } from "./clock-and-jobs-service";
import { cancelVisitMessages, draftVisitConfirmationOrCallTask } from "./message-service";
import { reserveVisitPlace } from "./visit-slot-service";
import { evaluateFamilyAccess, ForbiddenError, NotFoundError } from "./family-service";

const RECOMMENDATION_LABELS: Record<string, string> = {
  admit: "Admit",
  admit_with_support: "Admit with support",
  not_admitted: "Not admitted",
};

async function requireAssignedAdmissionsAccess(familyId: string, actor: SessionUser) {
  if (
    actor.role !== "super_admin" &&
    actor.role !== "head_of_admissions" &&
    actor.role !== "admissions_officer"
  ) {
    throw new ForbiddenError("You do not have permission to manage visits or assessments.");
  }
  const { family, permissions } = await evaluateFamilyAccess(familyId, actor);
  if (permissions.isUnassignedViewOnly) {
    throw new ForbiddenError("Assign this family before booking visits or recording assessments.");
  }
  return family;
}

export async function bookVisit(params: {
  familyId: string;
  applicationId: string;
  type: "tour" | "meeting" | "assessment";
  /** A visiting time from the calendar. Without one, give startsAt and endsAt. */
  slotId?: string | null;
  startsAt?: Date;
  endsAt?: Date;
  hostId?: string | null;
  notes?: string;
  actor: SessionUser;
  now?: Date;
}) {
  const family = await requireAssignedAdmissionsAccess(params.familyId, params.actor);
  const now = params.now ?? new Date();

  const [app] = await db
    .select({
      id: applications.id,
      childName: children.name,
    })
    .from(applications)
    .innerJoin(children, eq(applications.childId, children.id))
    .where(
      and(
        eq(applications.id, params.applicationId),
        eq(applications.familyId, family.id)
      )
    )
    .limit(1);

  if (!app) throw new NotFoundError("Application not found on this family.");

  const cleanNotes = params.notes?.trim() || null;

  const [visit] = await db.transaction(async (tx) => {
    const place = await reserveVisitPlace(tx, {
      type: params.type,
      familyId: family.id,
      applicationId: app.id,
      slotId: params.slotId,
      startsAt: params.startsAt,
      endsAt: params.endsAt,
      hostId: params.hostId ?? params.actor.id,
      now,
    });
    const rows = await tx
      .insert(visits)
      .values({
        familyId: family.id,
        applicationId: app.id,
        type: params.type,
        ...place,
        status: "booked",
        notes: cleanNotes,
        createdBy: params.actor.id,
      })
      .returning();

    await tx.insert(activities).values({
      familyId: family.id,
      applicationId: app.id,
      type: "visit",
      direction: "internal",
      summary: `${VISIT_TYPE_LABELS[params.type] ?? params.type} booked for ${app.childName}`,
      body: [formatDateTimeNairobi(place.startsAt), cleanNotes].filter(Boolean).join(" — "),
      createdBy: params.actor.id,
    });

    await tx
      .update(applications)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(applications.id, app.id));

    return rows;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "visit.book",
    entityType: "visit",
    entityId: visit.id,
    afterJson: {
      familyId: family.id,
      applicationId: app.id,
      type: params.type,
      startsAt: visit.startsAt.toISOString(),
      hostId: visit.hostId,
      slotId: visit.slotId,
    },
  });

  // VIS-03: Draft visit confirmation email into approval queue (or call task if no email)
  try {
    await draftVisitConfirmationOrCallTask(visit.id, params.actor);
  } catch (err) {
    console.error("Failed to draft visit confirmation:", err);
  }

  return visit;
}

export async function updateVisitStatus(params: {
  visitId: string;
  status: "attended" | "no_show" | "rescheduled" | "cancelled";
  /** When rescheduling: a visiting time from the calendar, or startsAt and endsAt. */
  slotId?: string | null;
  startsAt?: Date;
  endsAt?: Date;
  /** When rescheduling: the new host. Left out, the host stays. */
  hostId?: string | null;
  notes?: string;
  actor: SessionUser;
  now?: Date;
}) {
  const now = params.now ?? new Date();

  const [existing] = await db
    .select()
    .from(visits)
    .where(eq(visits.id, params.visitId))
    .limit(1);

  if (!existing) throw new NotFoundError("Visit not found.");

  // The host meets the family, so they can say who came even when another officer looks after them.
  const marksAttendance = params.status === "attended" || params.status === "no_show";
  const isAdmissionsHost =
    existing.hostId === params.actor.id && hasCapability(params.actor.role, "visit.calendar");
  if (!(marksAttendance && isAdmissionsHost)) {
    await requireAssignedAdmissionsAccess(existing.familyId, params.actor);
  }

  if (existing.status === "attended" || existing.status === "cancelled") {
    throw new Error(`This visit is already marked ${existing.status}.`);
  }

  // Rule: "Arrived" allowed from 30 minutes before starts_at; no-show blocked until after starts_at
  if (
    params.status === "attended" &&
    now.getTime() < existing.startsAt.getTime() - 30 * 60 * 1000
  ) {
    throw new Error(
      "A visit can only be marked attended within 30 minutes of its start time."
    );
  }
  if (params.status === "no_show" && now < existing.startsAt) {
    throw new Error("A visit cannot be marked no-show before its start time.");
  }

  if (params.status === "rescheduled" && params.slotId && params.slotId === existing.slotId) {
    throw new Error("The visit is already booked at that time.");
  }

  // A host who has left cannot take the new time, so it falls to whoever is rescheduling.
  let nextHostId = params.hostId ?? existing.hostId;
  if (params.status === "rescheduled" && !params.hostId) {
    const [host] = existing.hostId
      ? await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, existing.hostId), eq(users.status, "active")))
          .limit(1)
      : [];
    nextHostId = host?.id ?? params.actor.id;
  }

  const nextNotes = params.notes !== undefined ? params.notes.trim() || null : existing.notes;
  if (params.status === "cancelled" && !params.notes?.trim()) {
    throw new Error("Enter a reason when cancelling a visit.");
  }
  const statusLabel =
    params.status === "attended"
      ? "Attended"
      : params.status === "no_show"
        ? "No-show"
        : params.status === "rescheduled"
          ? "Rescheduled"
          : "Cancelled";

  const [updated] = await db.transaction(async (tx) => {
    const place =
      params.status === "rescheduled"
        ? await reserveVisitPlace(tx, {
            type: existing.type,
            familyId: existing.familyId,
            applicationId: existing.applicationId,
            slotId: params.slotId,
            startsAt: params.startsAt,
            endsAt: params.endsAt,
            hostId: nextHostId,
            ignoreVisitId: existing.id,
            now,
          })
        : null;
    const rows = await tx
      .update(visits)
      .set({ status: params.status, notes: nextNotes, ...place })
      .where(and(eq(visits.id, existing.id), eq(visits.status, existing.status)))
      .returning();
    if (rows.length === 0) {
      throw new Error("Someone else has just changed this visit. Reload the page and check it.");
    }

    await tx.insert(activities).values({
      familyId: existing.familyId,
      applicationId: existing.applicationId,
      type: "visit",
      direction: "internal",
      summary: `${VISIT_TYPE_LABELS[existing.type] ?? existing.type}: ${statusLabel}`,
      body: place
        ? `New time: ${formatDateTimeNairobi(place.startsAt)}${nextNotes ? ` — ${nextNotes}` : ""}`
        : nextNotes,
      outcome: statusLabel,
      createdBy: params.actor.id,
    });

    if (params.status === "attended") {
      await recordHumanActivityAndMaybeStopClock(tx, {
        familyId: existing.familyId,
        applicationId: existing.applicationId,
        activityType: "visit",
        now,
      });
    } else {
      await tx
        .update(applications)
        .set({ lastActivityAt: now, stalledFlaggedAt: null, updatedAt: now })
        .where(eq(applications.id, existing.applicationId));
    }

    return rows;
  });

  if (params.status === "attended") {
    const { stopFamilySequences } = await import("./sequence-service");
    await stopFamilySequences(existing.familyId, {
      reason: "Attended visit recorded.",
      stoppedBy: params.actor.id,
    });
  }

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "visit.status_update",
    entityType: "visit",
    entityId: updated.id,
    beforeJson: { status: existing.status, startsAt: existing.startsAt.toISOString() },
    afterJson: { status: updated.status, startsAt: updated.startsAt.toISOString() },
  });

  // Item 6: Rescheduling cancels old confirmation/reminder and drafts a new one; cancelling cancels them
  if (params.status === "rescheduled") {
    await cancelVisitMessages(updated.id, "Visit rescheduled to a new date/time");
    try {
      await draftVisitConfirmationOrCallTask(updated.id, params.actor);
    } catch (err) {
      console.error("Failed to re-draft confirmation after reschedule:", err);
    }
  } else if (params.status === "cancelled") {
    await cancelVisitMessages(updated.id, "Visit was cancelled");
  } else {
    // Nothing left to confirm or remind about once we know whether they came.
    await cancelVisitMessages(
      updated.id,
      params.status === "attended" ? "The family has arrived" : "The family did not come"
    );
  }

  return updated;
}

export async function recordAssessmentResult(params: {
  familyId: string;
  applicationId: string;
  visitId?: string | null;
  areas: Record<string, string | number>;
  scoreSummary?: string;
  assessorId?: string | null;
  comments?: string;
  recommendation: "admit" | "admit_with_support" | "not_admitted";
  actor: SessionUser;
}) {
  const family = await requireAssignedAdmissionsAccess(params.familyId, params.actor);

  const [app] = await db
    .select({
      id: applications.id,
      childId: applications.childId,
      childName: children.name,
    })
    .from(applications)
    .innerJoin(children, eq(applications.childId, children.id))
    .where(
      and(
        eq(applications.id, params.applicationId),
        eq(applications.familyId, family.id)
      )
    )
    .limit(1);

  if (!app) throw new NotFoundError("Application not found on this family.");

  let assessorId: string | null = params.assessorId ?? params.actor.id;
  if (assessorId) {
    const [assessor] = await db
      .select({ id: users.id, status: users.status })
      .from(users)
      .where(eq(users.id, assessorId))
      .limit(1);
    if (!assessor || assessor.status !== "active") {
      throw new Error("Choose an active staff member as the assessor.");
    }
    assessorId = assessor.id;
  }

  let validVisitId: string | null = null;
  if (params.visitId) {
    const [v] = await db
      .select({ id: visits.id })
      .from(visits)
      .where(and(eq(visits.id, params.visitId), eq(visits.applicationId, app.id)))
      .limit(1);
    if (v) validVisitId = v.id;
  }

  // Sanitise area keys/values — NEVER invent a score for blank entries
  const cleanAreas: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params.areas ?? {})) {
    const key = k.trim().slice(0, 80);
    if (!key) continue;
    if (typeof v === "number" && Number.isFinite(v)) {
      cleanAreas[key] = v;
    } else {
      const val = String(v ?? "").trim().slice(0, 80);
      if (val) cleanAreas[key] = val;
    }
  }

  const now = new Date();
  const scoreSummary = params.scoreSummary?.trim() || null;
  const comments = params.comments?.trim() || null;

  if (Object.keys(cleanAreas).length === 0 && !scoreSummary) {
    throw new Error("Enter at least one area score or an overall summary.");
  }
  if (!["admit", "admit_with_support", "not_admitted"].includes(params.recommendation)) {
    throw new Error("Choose a recommendation.");
  }

  const [saved] = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(assessmentResults)
      .values({
        visitId: validVisitId,
        applicationId: app.id,
        childId: app.childId,
        areas: cleanAreas,
        scoreSummary,
        assessorId,
        comments,
        recommendation: params.recommendation,
      })
      .returning();

    const recLabel = RECOMMENDATION_LABELS[params.recommendation] ?? params.recommendation;
    const areaSummary = Object.entries(cleanAreas)
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");

    await tx.insert(activities).values({
      familyId: family.id,
      applicationId: app.id,
      type: "visit",
      direction: "internal",
      summary: `Assessment recorded for ${app.childName} — ${recLabel}`,
      body: [scoreSummary, areaSummary, comments].filter(Boolean).join(" · ") || null,
      outcome: recLabel,
      createdBy: params.actor.id,
    });

    await tx
      .update(applications)
      .set({ lastActivityAt: now, updatedAt: now })
      .where(eq(applications.id, app.id));

    return rows;
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "assessment.record",
    entityType: "assessment_result",
    entityId: saved.id,
    afterJson: {
      familyId: family.id,
      applicationId: app.id,
      recommendation: params.recommendation,
    },
  });

  return saved;
}
