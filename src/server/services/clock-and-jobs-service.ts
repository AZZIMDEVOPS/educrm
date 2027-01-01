import { and, asc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  channelSlaTargets,
  children,
  families,
  inAppAlerts,
  stageTaskTemplates,
  systemSettings,
  tasks,
  users,
} from "@/db/schema";
import { logAudit } from "./audit-service";
import {
  addWorkingDaysAtHour,
  computeChannelResponseDue,
  formatWorkingClockLabel,
  loadWorkingCalendarFromDb,
  workingMinutesBetween,
} from "./working-time";
import type { ApplicationStage } from "@/lib/pipeline-stages";

type DbOrTx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

const OPEN_STAGES: ApplicationStage[] = [
  "new",
  "contacted",
  "qualified",
  "application_started",
  "application_complete",
  "interview_or_assessment",
  "offer_issued",
  "accepted",
];

/**
 * Removes SLA pre-breach warnings for one or more applications (e.g. when answered, lost, closed,
 * or when a calendar/target recalculation pushes the due time back out of the warning zone).
 */
export async function clearSlaWarningsForApplications(
  tx: DbOrTx,
  applicationIds: string[],
  resetFlag = false
): Promise<void> {
  if (applicationIds.length === 0) return;
  await tx
    .delete(inAppAlerts)
    .where(
      and(
        inArray(inAppAlerts.applicationId, applicationIds),
        eq(inAppAlerts.kind, "sla_warning")
      )
    );
  if (resetFlag) {
    await tx
      .update(applications)
      .set({ slaWarningAt: null })
      .where(inArray(applications.id, applicationIds));
  }
}

/**
 * Recalculates `firstResponseDueAt` for every unanswered open enquiry inside the caller's
 * transaction whenever working hours, public holidays, or channel SLA targets change.
 * Any SLA warning that is no longer true is removed and `slaWarningAt` is cleared so it
 * can be raised again later when the new threshold is reached.
 */
export async function recalculateOpenResponseClocks(
  tx: DbOrTx,
  now = new Date()
): Promise<{ recalculatedCount: number; clearedWarningsCount: number }> {
  const cal = await loadWorkingCalendarFromDb(tx);
  const slaRows = await tx.select().from(channelSlaTargets);
  const slaByChannel = new Map(slaRows.map((s) => [s.channel, s]));

  const openUnanswered = await tx
    .select({
      id: applications.id,
      createdAt: applications.createdAt,
      firstChannel: applications.firstChannel,
      slaWarningAt: applications.slaWarningAt,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .where(
      and(
        eq(families.status, "active"),
        inArray(applications.stage, OPEN_STAGES),
        isNull(applications.firstRespondedAt),
        ne(applications.firstResponseStatus, "not_measured")
      )
    );

  const clearedIds: string[] = [];

  for (const app of openUnanswered) {
    const sla = slaByChannel.get(app.firstChannel);
    const targetMins = sla?.targetWorkingMinutes ?? 240;
    const warnPct = sla?.warningThresholdPercent ?? 75;
    const newDueAt = computeChannelResponseDue(app.createdAt, app.firstChannel, targetMins, cal);

    const effectiveTargetMins =
      targetMins <= 0
        ? Math.max(60, workingMinutesBetween(app.createdAt, newDueAt, cal))
        : targetMins;
    const remainingMins = workingMinutesBetween(now, newDueAt, cal);
    const warnRemainingThreshold = Math.round(effectiveTargetMins * ((100 - warnPct) / 100));

    const warningNoLongerTrue = remainingMins > warnRemainingThreshold;
    if (warningNoLongerTrue) {
      clearedIds.push(app.id);
    }

    await tx
      .update(applications)
      .set({
        firstResponseDueAt: newDueAt,
        ...(warningNoLongerTrue ? { slaWarningAt: null } : {}),
      })
      .where(eq(applications.id, app.id));
  }

  if (clearedIds.length > 0) {
    await clearSlaWarningsForApplications(tx, clearedIds, false);
  }

  return {
    recalculatedCount: openUnanswered.length,
    clearedWarningsCount: clearedIds.length,
  };
}

/**
 * Stops the first-response clock ONLY on a real human reply:
 * - A logged `call` where outcome === "answered"
 * - A logged `meeting` or attended `visit`
 * - A `social_reply`: staff record that they answered on the social media page itself
 * Never stops on "no_answer", "busy", "wrong_number", notes, or system entries.
 * Always updates `lastActivityAt` and clears `stalledFlaggedAt` because a human touched the record.
 * When a parent answers, also stops the clock for all unanswered sibling applications in the same
 * family that belong to the same owner, and removes their SLA warnings.
 */
export async function recordHumanActivityAndMaybeStopClock(
  tx: DbOrTx,
  params: {
    familyId: string;
    applicationId?: string | null;
    activityType: "call" | "meeting" | "visit" | "note" | "email" | "document" | "social_reply";
    outcome?: string | null;
    outboundMessageId?: string | null;
    now: Date;
  }
): Promise<{ stoppedApplicationIds: string[] }> {
  const stopsClock =
    params.activityType === "meeting" ||
    params.activityType === "visit" ||
    params.activityType === "social_reply" ||
    (params.activityType === "call" && params.outcome === "answered") ||
    (params.activityType === "email" && params.outcome === "sent");

  // Target specific application if provided, otherwise all open applications in the family
  const primaryApps = await tx
    .select({
      id: applications.id,
      ownerId: applications.ownerId,
      createdAt: applications.createdAt,
      firstRespondedAt: applications.firstRespondedAt,
      firstResponseStatus: applications.firstResponseStatus,
      stage: applications.stage,
    })
    .from(applications)
    .where(
      params.applicationId
        ? eq(applications.id, params.applicationId)
        : and(
            eq(applications.familyId, params.familyId),
            inArray(applications.stage, OPEN_STAGES)
          )
    );

  if (primaryApps.length === 0) {
    return { stoppedApplicationIds: [] };
  }

  // If stopping the clock on a specific child, also include all other unanswered open siblings
  // in the same family that share the same owner (Item 9).
  const targetAppsMap = new Map(primaryApps.map((a) => [a.id, a]));
  if (stopsClock && params.applicationId && primaryApps[0]) {
    const primaryOwnerId = primaryApps[0].ownerId;
    const siblingApps = await tx
      .select({
        id: applications.id,
        ownerId: applications.ownerId,
        createdAt: applications.createdAt,
        firstRespondedAt: applications.firstRespondedAt,
        firstResponseStatus: applications.firstResponseStatus,
        stage: applications.stage,
      })
      .from(applications)
      .where(
        and(
          eq(applications.familyId, params.familyId),
          inArray(applications.stage, OPEN_STAGES),
          isNull(applications.firstRespondedAt),
          ne(applications.firstResponseStatus, "not_measured"),
          primaryOwnerId ? eq(applications.ownerId, primaryOwnerId) : isNull(applications.ownerId)
        )
      );
    for (const sib of siblingApps) {
      if (!targetAppsMap.has(sib.id)) {
        targetAppsMap.set(sib.id, sib);
      }
    }
  }

  const cal = stopsClock ? await loadWorkingCalendarFromDb(tx) : null;
  const stoppedApplicationIds: string[] = [];

  for (const app of targetAppsMap.values()) {
    const patch: Partial<typeof applications.$inferInsert> = {
      lastActivityAt: params.now,
      stalledFlaggedAt: null,
      updatedAt: params.now,
    };

    if (
      stopsClock &&
      cal &&
      app.firstRespondedAt === null &&
      app.firstResponseStatus !== "not_measured"
    ) {
      patch.firstRespondedAt = params.now;
      patch.firstResponseWorkingMins = Math.max(
        0,
        workingMinutesBetween(app.createdAt, params.now, cal)
      );
      patch.firstResponseOutboundMessageId = params.outboundMessageId ?? null;
      patch.firstResponseReopenedAt = null;
      patch.firstResponseReopenedReason = null;
      stoppedApplicationIds.push(app.id);
    }

    await tx.update(applications).set(patch).where(eq(applications.id, app.id));
  }

  if (stoppedApplicationIds.length > 0) {
    await clearSlaWarningsForApplications(tx, stoppedApplicationIds, false);
  }

  return { stoppedApplicationIds };
}

/**
 * Guarantees that any open or waitlisted application always has at least one dated open next step
 * (TSK-02 / Milestone 4 review item 7). No-op for terminal stages (enrolled, lost, closed_duplicate).
 */
export async function ensureApplicationHasNextStep(
  tx: DbOrTx,
  params: {
    applicationId: string;
    familyId: string;
    childName: string;
    stage: ApplicationStage;
    ownerId: string | null;
    fallbackOwnerId: string;
    now: Date;
    title?: string;
    dueAt?: Date;
  }
): Promise<boolean> {
  if (
    params.stage === "enrolled" ||
    params.stage === "lost" ||
    params.stage === "closed_duplicate"
  ) {
    return false;
  }

  const [existingOpen] = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.applicationId, params.applicationId), eq(tasks.status, "open")))
    .limit(1);

  if (existingOpen) return false;

  const cal = await loadWorkingCalendarFromDb(tx);
  const dueAt =
    params.dueAt && params.dueAt.getTime() > params.now.getTime()
      ? params.dueAt
      : addWorkingDaysAtHour(params.now, 1, cal, 10);
  const title =
    params.title?.trim() ||
    (params.stage === "waitlisted"
      ? `Check waitlist place for ${params.childName}`
      : `Follow up about ${params.childName}`);

  await tx.insert(tasks).values({
    familyId: params.familyId,
    applicationId: params.applicationId,
    type: "call",
    title,
    dueAt,
    ownerId: params.ownerId ?? params.fallbackOwnerId,
    status: "open",
    taskKind: "manual",
  });

  return true;
}

/**
 * Applies active stage task templates (TSK-04) when an application enters `stage`.
 * Deduplicated by `templateKey` so re-entering or re-running never duplicates an open template task.
 */
export async function applyStageTaskTemplates(
  tx: DbOrTx,
  params: {
    applicationId: string;
    familyId: string;
    childName: string;
    stage: ApplicationStage;
    ownerId: string | null;
    fallbackOwnerId: string;
    now: Date;
  }
): Promise<number> {
  const templates = await tx
    .select()
    .from(stageTaskTemplates)
    .where(
      and(
        eq(stageTaskTemplates.stage, params.stage),
        eq(stageTaskTemplates.isActive, true)
      )
    )
    .orderBy(asc(stageTaskTemplates.sortOrder));

  if (templates.length === 0) return 0;

  const cal = await loadWorkingCalendarFromDb(tx);
  const taskOwnerId = params.ownerId ?? params.fallbackOwnerId;
  let created = 0;

  for (const tpl of templates) {
    const [existing] = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.applicationId, params.applicationId),
          eq(tasks.status, "open"),
          eq(tasks.templateKey, tpl.id)
        )
      )
      .limit(1);

    if (existing) continue;

    const title = tpl.titleTemplate.replace(/\{\{\s*child\s*\}\}/gi, params.childName);
    const dueAt = addWorkingDaysAtHour(params.now, tpl.dueWorkingDays, cal, 9);
    const validType =
      tpl.taskType === "call" ||
      tpl.taskType === "email" ||
      tpl.taskType === "meeting" ||
      tpl.taskType === "other"
        ? tpl.taskType
        : "call";

    await tx.insert(tasks).values({
      familyId: params.familyId,
      applicationId: params.applicationId,
      type: validType,
      title,
      dueAt,
      ownerId: taskOwnerId,
      status: "open",
      taskKind: "stage_template",
      templateKey: tpl.id,
    });
    created += 1;
  }

  return created;
}

/**
 * Raises in-app pre-breach warnings to Head of Admissions (TSK-07) when an unanswered enquiry
 * reaches >= warningThresholdPercent (default 75%) of its channel target.
 * Does NOT touch `lastActivityAt` and never sends external messages.
 */
export async function processResponseClockWarnings(now = new Date()): Promise<{
  warnedCount: number;
  warnedApplicationIds: string[];
}> {
  const warnedApplicationIds: string[] = [];

  await db.transaction(async (tx) => {
    const cal = await loadWorkingCalendarFromDb(tx);
    const slaRows = await tx.select().from(channelSlaTargets);
    const slaByChannel = new Map(slaRows.map((s) => [s.channel, s]));

    const pending = await tx
      .select({
        id: applications.id,
        familyId: applications.familyId,
        reference: applications.reference,
        createdAt: applications.createdAt,
        firstChannel: applications.firstChannel,
        firstResponseDueAt: applications.firstResponseDueAt,
        ownerId: applications.ownerId,
        ownerName: users.name,
        childName: children.name,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(users, eq(users.id, applications.ownerId))
      .where(
        and(
          eq(families.status, "active"),
          inArray(applications.stage, OPEN_STAGES),
          isNull(applications.firstRespondedAt),
          ne(applications.firstResponseStatus, "not_measured"),
          isNull(applications.slaWarningAt),
          sql`${applications.firstResponseDueAt} IS NOT NULL`
        )
      );

    for (const app of pending) {
      if (!app.firstResponseDueAt) continue;
      const sla = slaByChannel.get(app.firstChannel);
      const targetMins = sla?.targetWorkingMinutes ?? 240;
      const warnPct = sla?.warningThresholdPercent ?? 75;
      const effectiveTargetMins =
        targetMins <= 0
          ? Math.max(60, workingMinutesBetween(app.createdAt, app.firstResponseDueAt, cal))
          : targetMins;
      const remainingMins = workingMinutesBetween(now, app.firstResponseDueAt, cal);
      const warnRemainingThreshold = Math.round(effectiveTargetMins * ((100 - warnPct) / 100));

      if (remainingMins > warnRemainingThreshold) continue;

      await tx
        .update(applications)
        .set({ slaWarningAt: now })
        .where(eq(applications.id, app.id));

      const clockText = formatWorkingClockLabel(remainingMins, {
        now,
        cal,
        dueAt: app.firstResponseDueAt,
      });
      const ownerLabel = app.ownerName ?? "Unassigned";
      const message = `${app.childName} (${app.reference}, ${ownerLabel}) is approaching or past its first-response target (${clockText}).`;

      await tx
        .insert(inAppAlerts)
        .values({
          recipientRole: "head_of_admissions",
          applicationId: app.id,
          familyId: app.familyId,
          kind: "sla_warning",
          message,
          dedupeKey: `sla_warning:${app.id}`,
        })
        .onConflictDoNothing({ target: inAppAlerts.dedupeKey });

      warnedApplicationIds.push(app.id);
    }
  });

  for (const appId of warnedApplicationIds) {
    await logAudit({
      action: "application.sla_warning",
      entityType: "application",
      entityId: appId,
      afterJson: { slaWarningAt: now.toISOString() },
    });
  }

  return { warnedCount: warnedApplicationIds.length, warnedApplicationIds };
}

/**
 * 1) Raises in-app reminders for open tasks due within the next 60 minutes (TSK-06).
 * 2) Flags open applications untouched for >= stalled_lead_days (default 7) (TSK-08).
 * Does NOT touch `lastActivityAt` and creates zero duplicates on repeated runs.
 */
export async function processTaskRemindersAndStalledLeads(now = new Date()): Promise<{
  taskRemindersCount: number;
  stalledFlaggedCount: number;
}> {
  let taskRemindersCount = 0;
  let stalledFlaggedCount = 0;

  await db.transaction(async (tx) => {
    // 1. Upcoming task reminders (due within next 60 minutes)
    const soonCutoff = new Date(now.getTime() + 60 * 60 * 1000);
    const dueSoonTasks = await tx
      .select({
        id: tasks.id,
        familyId: tasks.familyId,
        applicationId: tasks.applicationId,
        title: tasks.title,
        dueAt: tasks.dueAt,
        ownerId: tasks.ownerId,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.status, "open"),
          isNull(tasks.remindedAt),
          lte(tasks.dueAt, soonCutoff),
          sql`${tasks.dueAt} > ${now.toISOString()}::timestamptz`
        )
      );

    for (const t of dueSoonTasks) {
      await tx
        .update(tasks)
        .set({ remindedAt: now })
        .where(eq(tasks.id, t.id));

      await tx
        .insert(inAppAlerts)
        .values({
          recipientRole: "admissions_officer",
          recipientUserId: t.ownerId,
          applicationId: t.applicationId,
          familyId: t.familyId,
          kind: "task_reminder",
          message: `Task due soon: ${t.title}`,
          dedupeKey: `task_reminder:${t.id}`,
        })
        .onConflictDoNothing({ target: inAppAlerts.dedupeKey });

      taskRemindersCount += 1;
    }

    // 2. Stalled leads (untouched by human activity or stage move for >= stalled_lead_days)
    const [stalledSetting] = await tx
      .select()
      .from(systemSettings)
      .where(eq(systemSettings.key, "stalled_lead_days"))
      .limit(1);
    const stalledDays = Math.max(1, Number(stalledSetting?.value ?? 7) || 7);
    const stalledCutoff = new Date(now.getTime() - stalledDays * 24 * 60 * 60 * 1000);

    const stalledApps = await tx
      .select({
        id: applications.id,
        familyId: applications.familyId,
        reference: applications.reference,
        lastActivityAt: applications.lastActivityAt,
        ownerName: users.name,
        childName: children.name,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(users, eq(users.id, applications.ownerId))
      .where(
        and(
          eq(families.status, "active"),
          inArray(applications.stage, OPEN_STAGES),
          isNull(applications.stalledFlaggedAt),
          lte(applications.lastActivityAt, stalledCutoff)
        )
      );

    for (const app of stalledApps) {
      await tx
        .update(applications)
        .set({ stalledFlaggedAt: now })
        .where(eq(applications.id, app.id));

      const daysUntouched = Math.max(
        stalledDays,
        Math.floor((now.getTime() - app.lastActivityAt.getTime()) / (24 * 60 * 60 * 1000))
      );
      const cycleKey = app.lastActivityAt.toISOString().slice(0, 10);

      await tx
        .insert(inAppAlerts)
        .values({
          recipientRole: "head_of_admissions",
          applicationId: app.id,
          familyId: app.familyId,
          kind: "stalled",
          message: `${app.childName} (${app.reference}, ${app.ownerName ?? "Unassigned"}) has been stalled for ${daysUntouched} days.`,
          dedupeKey: `stalled:${app.id}:${cycleKey}`,
        })
        .onConflictDoNothing({ target: inAppAlerts.dedupeKey });

      stalledFlaggedCount += 1;
    }
  });

  return { taskRemindersCount, stalledFlaggedCount };
}
