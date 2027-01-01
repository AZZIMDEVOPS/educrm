import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  assessmentResults,
  capacities,
  children,
  documents,
  documentTypes,
  families,
  grades,
  intakes,
  lostReasons,
  publicHolidays,
  sections,
  stageChanges,
  systemSettings,
  tasks,
  users,
  workingHours,
} from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { logAudit } from "./audit-service";
import { ForbiddenError, NotFoundError } from "./family-service";
import {
  applyStageTaskTemplates,
  clearSlaWarningsForApplications,
  ensureApplicationHasNextStep,
  processResponseClockWarnings,
  processTaskRemindersAndStalledLeads,
  recordHumanActivityAndMaybeStopClock,
} from "./clock-and-jobs-service";
import {
  cancelOfferDrafts,
  draftOfferEmailOrCallTask,
} from "./message-service";
import {
  rebuildWaitingSequenceDraftsForApplication,
  stopApplicationSequenceIfInvalidStage,
} from "./sequence-service";
import { resolveOrGenerateOfferLetter } from "./offer-letter-service";
import {
  addWorkingMinutes,
  countWorkingDaysBetween,
  getNextWorkingOpenTime,
  isWithinWorkingHours,
  loadWorkingCalendarFromDb,
} from "./working-time";
import {
  ACCEPTANCE_METHODS,
  type ApplicationStage,
  canEnterLostFrom,
  canEnterWaitlistFrom,
  formatStageLabel,
  getStageIndex,
  isMainPipelineStage,
  MAIN_STAGE_KEYS,
} from "@/lib/pipeline-stages";

export class StageRuleError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(message: string, code = "STAGE_RULE_VIOLATION", details?: Record<string, unknown>) {
    super(message);
    this.name = "StageRuleError";
    this.code = code;
    this.details = details;
  }
}

export interface WaitlistPrompt {
  masked: boolean;
  applicationId: string | null;
  familyId: string | null;
  childName: string | null;
  reference: string | null;
  waitlistPosition: number | null;
  gradeName: string;
  intakeName: string;
  ownerId: string | null;
  ownerName: string | null;
}

export interface CapacitySummary {
  intakeId: string;
  gradeId: string;
  places: number;
  reserved: number;
  enrolled: number;
  available: number;
  overCapacity: boolean;
}

export interface MoveStageInput {
  applicationId: string;
  toStage: Exclude<ApplicationStage, "closed_duplicate">;
  /** Required for backward moves (HoA / Super Admin only) */
  reason?: string;
  /** Optional grade/intake to set inline when missing (e.g. moving to Qualified or Waitlisted) */
  gradeId?: string;
  intakeId?: string;
  /** Required when moving to offer_issued */
  offerExpiresAt?: string | Date;
  /** Required when issuing an offer while other children are waitlisted for the same grade & intake */
  waitlistBypassReason?: string;
  /** Required when moving to accepted */
  acceptedAt?: string | Date;
  acceptanceMethod?: string;
  acceptanceFeePaid?: boolean;
  /** Required when moving to enrolled (typed from OnlineSMIS, never generated) */
  admissionNumber?: string;
  /** Required when moving to lost */
  lostReasonId?: string;
  lostReasonNote?: string;
  /** Optional call outcome when moving an unanswered enquiry out of New */
  callOutcome?: "answered" | "no_answer" | "busy" | "wrong_number" | "not_called";
  callSummary?: string;
  actor: SessionUser;
}

export interface MoveStageResult {
  applicationId: string;
  familyId: string;
  fromStage: ApplicationStage;
  toStage: ApplicationStage;
  waitlistPosition: number | null;
  waitlistPrompt: WaitlistPrompt | null;
  capacity: CapacitySummary | null;
}

type DbOrTx = Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db;

const VALID_ACCEPTANCE_METHODS = new Set<string>(ACCEPTANCE_METHODS);

/**
 * Recalculates reserved & enrolled counts from live applications (excluding closed_duplicate
 * and lapsed offers) and locks/syncs the capacities row inside a transaction.
 */
export async function syncCapacityForGradeIntake(
  tx: DbOrTx,
  intakeId: string,
  gradeId: string
): Promise<CapacitySummary> {
  const locked = await tx.execute(
    sql`SELECT id, places FROM capacities WHERE intake_id = ${intakeId} AND grade_id = ${gradeId} FOR UPDATE`
  );
  const existingRow = (locked.rows as Array<{ id: string; places: number }>)[0];

  const counts = await tx.execute(sql`
    SELECT
      COUNT(*) FILTER (
        WHERE stage = 'accepted'
           OR (stage = 'offer_issued' AND offer_lapsed_at IS NULL)
      )::int AS reserved_count,
      COUNT(*) FILTER (WHERE stage = 'enrolled')::int AS enrolled_count
    FROM applications
    WHERE intake_id = ${intakeId}
      AND grade_id = ${gradeId}
      AND stage <> 'closed_duplicate'
  `);
  const row = (counts.rows as Array<{ reserved_count: number; enrolled_count: number }>)[0];
  const reserved = Number(row?.reserved_count ?? 0);
  const enrolled = Number(row?.enrolled_count ?? 0);
  const places = existingRow ? Number(existingRow.places) : 0;

  if (existingRow) {
    await tx
      .update(capacities)
      .set({ reserved, enrolled, updatedAt: new Date() })
      .where(eq(capacities.id, existingRow.id));
  }

  return {
    intakeId,
    gradeId,
    places,
    reserved,
    enrolled,
    available: places - reserved - enrolled,
    overCapacity: reserved + enrolled > places,
  };
}

/**
 * When a reserved place opens up in (intakeId, gradeId):
 * 1) Finds the #1 waitlisted application.
 * 2) Creates a deduplicated open task for that waitlisted child's owner (or active HoA/Admin fallback).
 * 3) Returns a WaitlistPrompt masked if `actor` is an Admissions Officer who cannot open that family.
 */
async function notifyNextWaitlistedOnPlaceOpened(
  tx: DbOrTx,
  params: {
    intakeId: string | null;
    gradeId: string | null;
    actor?: SessionUser;
    now: Date;
  }
): Promise<WaitlistPrompt | null> {
  if (!params.intakeId || !params.gradeId) return null;

  const [next] = await tx
    .select({
      applicationId: applications.id,
      familyId: applications.familyId,
      reference: applications.reference,
      waitlistPosition: applications.waitlistPosition,
      ownerId: applications.ownerId,
      ownerName: users.name,
      childName: children.name,
      gradeName: grades.name,
      intakeName: intakes.name,
    })
    .from(applications)
    .innerJoin(children, eq(children.id, applications.childId))
    .innerJoin(grades, eq(grades.id, applications.gradeId))
    .innerJoin(intakes, eq(intakes.id, applications.intakeId))
    .leftJoin(users, eq(users.id, applications.ownerId))
    .where(
      and(
        eq(applications.intakeId, params.intakeId),
        eq(applications.gradeId, params.gradeId),
        eq(applications.stage, "waitlisted")
      )
    )
    .orderBy(
      asc(applications.waitlistPosition),
      asc(applications.waitlistedAt),
      asc(applications.createdAt)
    )
    .limit(1);

  if (!next) return null;

  // Determine task recipient: the waitlisted child's owner, or fallback to HoA/Super Admin if unassigned
  let taskOwnerId = next.ownerId;
  if (!taskOwnerId) {
    const [fallback] = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.status, "active"),
          inArray(users.role, ["head_of_admissions", "super_admin"])
        )
      )
      .orderBy(asc(users.role))
      .limit(1);
    taskOwnerId = fallback?.id ?? null;
  }

  if (taskOwnerId) {
    const taskTitle = `Place opened in ${next.gradeName} (${next.intakeName}) — contact ${next.childName} (#${next.waitlistPosition ?? 1} on waitlist)`;
    const [existingTask] = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.applicationId, next.applicationId),
          eq(tasks.status, "open"),
          eq(tasks.title, taskTitle)
        )
      )
      .limit(1);

    if (!existingTask) {
      await tx.insert(tasks).values({
        familyId: next.familyId,
        applicationId: next.applicationId,
        type: "call",
        title: taskTitle,
        dueAt: params.now,
        ownerId: taskOwnerId,
        status: "open",
      });
    }
  }

  const canActorView =
    !params.actor ||
    params.actor.role === "super_admin" ||
    params.actor.role === "head_of_admissions" ||
    next.ownerId === params.actor.id ||
    next.ownerId === null;

  if (!canActorView) {
    return {
      masked: true,
      applicationId: null,
      familyId: null,
      childName: null,
      reference: null,
      waitlistPosition: next.waitlistPosition,
      gradeName: next.gradeName,
      intakeName: next.intakeName,
      ownerId: next.ownerId,
      ownerName: next.ownerName ?? "another officer",
    };
  }

  return {
    masked: false,
    applicationId: next.applicationId,
    familyId: next.familyId,
    childName: next.childName,
    reference: next.reference,
    waitlistPosition: next.waitlistPosition,
    gradeName: next.gradeName,
    intakeName: next.intakeName,
    ownerId: next.ownerId,
    ownerName: next.ownerName ?? null,
  };
}

/**
 * Checks if any other children are waitlisted for (intakeId, gradeId) when issuing or re-reserving an offer.
 * Requires an explicit `waitlistBypassReason` when passing waitlisted children.
 */
async function checkWaitlistBypass(
  tx: DbOrTx,
  params: {
    applicationId: string;
    intakeId: string;
    gradeId: string;
    waitlistBypassReason?: string;
    actor: SessionUser;
  }
): Promise<string | null> {
  const waitingRows = await tx
    .select({
      applicationId: applications.id,
      waitlistPosition: applications.waitlistPosition,
      ownerId: applications.ownerId,
      childName: children.name,
      gradeName: grades.name,
      intakeName: intakes.name,
    })
    .from(applications)
    .innerJoin(children, eq(children.id, applications.childId))
    .innerJoin(grades, eq(grades.id, applications.gradeId))
    .innerJoin(intakes, eq(intakes.id, applications.intakeId))
    .where(
      and(
        eq(applications.intakeId, params.intakeId),
        eq(applications.gradeId, params.gradeId),
        eq(applications.stage, "waitlisted"),
        ne(applications.id, params.applicationId)
      )
    )
    .orderBy(
      asc(applications.waitlistPosition),
      asc(applications.waitlistedAt),
      asc(applications.createdAt)
    );

  if (waitingRows.length === 0) return null;

  const first = waitingRows[0];
  const pos = first.waitlistPosition ?? 1;
  const trimmed = params.waitlistBypassReason?.trim() ?? "";

  if (!trimmed) {
    const canSeeFirst =
      params.actor.role === "super_admin" ||
      params.actor.role === "head_of_admissions" ||
      first.ownerId === params.actor.id ||
      first.ownerId === null;

    const whoLabel = canSeeFirst
      ? `${first.childName} (waitlist #${pos})`
      : `waitlist #${pos}`;

    throw new StageRuleError(
      `${waitingRows.length} ${waitingRows.length === 1 ? "child is" : "children are"} waiting for ${first.gradeName} (${first.intakeName}), starting with ${whoLabel}. Enter a reason to issue this offer ahead of the waitlist.`,
      "WAITLIST_BYPASS_REASON_REQUIRED",
      {
        waitlistCount: waitingRows.length,
        firstPosition: pos,
        gradeName: first.gradeName,
        intakeName: first.intakeName,
        firstChildLabel: whoLabel,
      }
    );
  }

  return `Issued ahead of waitlist (#${pos} waiting, ${waitingRows.length} total): ${trimmed}`;
}

/**
 * Helper: Nairobi calendar date string (YYYY-MM-DD) and day of week (0=Sun..6=Sat).
 */
function getNairobiDateParts(date: Date): { ymd: string; dow: number } {
  const nairobi = new Date(date.getTime() + 3 * 60 * 60 * 1000);
  const y = nairobi.getUTCFullYear();
  const m = String(nairobi.getUTCMonth() + 1).padStart(2, "0");
  const d = String(nairobi.getUTCDate()).padStart(2, "0");
  return { ymd: `${y}-${m}-${d}`, dow: nairobi.getUTCDay() };
}

/**
 * Subtracts `workingDays` Nairobi working days (respecting working_hours and public_holidays).
 */
function subtractWorkingDays(
  targetDate: Date,
  workingDays: number,
  openDays: Set<number>,
  holidays: Set<string>
): Date {
  const effectiveOpen = openDays.size > 0 ? openDays : new Set([1, 2, 3, 4, 5, 6]);
  let cursor = new Date(targetDate.getTime());
  let remaining = workingDays;
  let guard = 0;
  while (remaining > 0 && guard < 30) {
    cursor = new Date(cursor.getTime() - 24 * 60 * 60 * 1000);
    const { ymd, dow } = getNairobiDateParts(cursor);
    if (effectiveOpen.has(dow) && !holidays.has(ymd)) {
      remaining -= 1;
    }
    guard += 1;
  }
  return cursor;
}

/**
 * Adds `workingDays` Nairobi working days (used for default next step when reopening).
 */
function addWorkingDays(
  startDate: Date,
  workingDays: number,
  openDays: Set<number>,
  holidays: Set<string>
): Date {
  const effectiveOpen = openDays.size > 0 ? openDays : new Set([1, 2, 3, 4, 5, 6]);
  let cursor = new Date(startDate.getTime());
  let remaining = workingDays;
  let guard = 0;
  while (remaining > 0 && guard < 30) {
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
    const { ymd, dow } = getNairobiDateParts(cursor);
    if (effectiveOpen.has(dow) && !holidays.has(ymd)) {
      remaining -= 1;
    }
    guard += 1;
  }
  // Set to 09:00 Africa/Nairobi (06:00 UTC)
  const { ymd } = getNairobiDateParts(cursor);
  return new Date(`${ymd}T09:00:00+03:00`);
}

async function loadWorkingCalendar(tx: DbOrTx) {
  const [whRows, holRows] = await Promise.all([
    tx.select().from(workingHours),
    tx.select().from(publicHolidays),
  ]);
  const openDays = new Set<number>(
    whRows.filter((w) => w.isOpen).map((w) => w.dayOfWeek)
  );
  const holidays = new Set<string>(holRows.map((h) => String(h.holidayDate)));
  return { openDays, holidays };
}

/**
 * Automatically lapses expired offers (PIP-06 / PIP-09):
 * - Marks offer_lapsed_at
 * - Releases the reserved place on capacities
 * - Notifies the #1 waitlisted child's owner (with deduplicated task)
 * - Logs an activity & audit entry and creates a follow-up task for the offer owner
 */
export async function processExpiredOffers(now = new Date()): Promise<{
  lapsedCount: number;
  lapsedApplicationIds: string[];
}> {
  const lapsedApplicationIds: string[] = [];

  await db.transaction(async (tx) => {
    const expired = await tx.execute(sql`
      SELECT id, family_id, child_id, grade_id, intake_id, owner_id, offer_expires_at, reference
      FROM applications
      WHERE stage = 'offer_issued'
        AND offer_lapsed_at IS NULL
        AND offer_expires_at IS NOT NULL
        AND offer_expires_at <= ${now.toISOString()}::timestamptz
      FOR UPDATE SKIP LOCKED
    `);

    const rows = expired.rows as Array<{
      id: string;
      family_id: string;
      child_id: string;
      grade_id: string | null;
      intake_id: string | null;
      owner_id: string | null;
      offer_expires_at: string;
      reference: string;
    }>;

    for (const row of rows) {
      // Do NOT update lastActivityAt on system lapse (stalled timer only resets on human activity/stage move)
      await tx
        .update(applications)
        .set({
          offerLapsedAt: now,
          updatedAt: now,
        })
        .where(eq(applications.id, row.id));

      // Close any old offer expiry reminder tasks for this application
      await tx
        .update(tasks)
        .set({
          status: "cancelled",
          outcome: "Closed automatically when offer lapsed",
          completedAt: now,
        })
        .where(
          and(
            eq(tasks.applicationId, row.id),
            eq(tasks.status, "open"),
            eq(tasks.taskKind, "offer_expiry_reminder")
          )
        );

      if (row.intake_id && row.grade_id) {
        await syncCapacityForGradeIntake(tx, row.intake_id, row.grade_id);
      }

      const [childRow] = await tx
        .select({ name: children.name })
        .from(children)
        .where(eq(children.id, row.child_id))
        .limit(1);
      const childName = childRow?.name ?? "Child";

      const waitlistPrompt = await notifyNextWaitlistedOnPlaceOpened(tx, {
        intakeId: row.intake_id,
        gradeId: row.grade_id,
        now,
      });

      const waitlistNote =
        waitlistPrompt && !waitlistPrompt.masked && waitlistPrompt.childName
          ? ` Next on the waitlist for ${waitlistPrompt.gradeName} (${waitlistPrompt.intakeName}): ${waitlistPrompt.childName} (#${waitlistPrompt.waitlistPosition ?? 1}).`
          : "";

      await tx.insert(activities).values({
        familyId: row.family_id,
        applicationId: row.id,
        type: "system",
        direction: "internal",
        summary: `Offer lapsed for ${childName} — reserved place released`,
        body: `The offer for ${childName} (${row.reference}) expired and its reserved place was released automatically. Extend the offer if a place is still free, or close as Lost.${waitlistNote}`,
        metadata: {
          kind: "offer_lapsed",
          offerExpiresAt: row.offer_expires_at,
        },
      });

      if (row.owner_id) {
        const taskTitle = "Extend the offer or close as Lost";
        const [existingTask] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.applicationId, row.id),
              eq(tasks.status, "open"),
              eq(tasks.taskKind, "offer_lapsed")
            )
          )
          .limit(1);

        if (!existingTask) {
          await tx.insert(tasks).values({
            familyId: row.family_id,
            applicationId: row.id,
            type: "call",
            title: taskTitle,
            dueAt: now,
            ownerId: row.owner_id,
            status: "open",
            taskKind: "offer_lapsed",
          });
        }
      }

      lapsedApplicationIds.push(row.id);
    }
  });

  for (const appId of lapsedApplicationIds) {
    await cancelOfferDrafts(appId, "Offer lapsed");
    await logAudit({
      action: "application.offer_lapsed",
      entityType: "application",
      entityId: appId,
      afterJson: { offerLapsedAt: now.toISOString() },
    });
  }

  return { lapsedCount: lapsedApplicationIds.length, lapsedApplicationIds };
}

/**
 * Reminds the owner 2 working days before an active offer expires (PIP-09).
 * Safe to call repeatedly from a scheduled job or page load (idempotent via offer_expiry_reminded_at).
 */
export async function sendOfferExpiryReminders(now = new Date()): Promise<{
  remindedCount: number;
  remindedApplicationIds: string[];
}> {
  const remindedApplicationIds: string[] = [];

  await db.transaction(async (tx) => {
    const cal = await loadWorkingCalendarFromDb(tx);
    const { openDays, holidays } = await loadWorkingCalendar(tx);

    const activeOffers = await tx.execute(sql`
      SELECT id, family_id, child_id, owner_id, offer_expires_at, reference
      FROM applications
      WHERE stage = 'offer_issued'
        AND offer_lapsed_at IS NULL
        AND offer_expiry_reminded_at IS NULL
        AND offer_expires_at IS NOT NULL
        AND offer_expires_at > ${now.toISOString()}::timestamptz
      FOR UPDATE SKIP LOCKED
    `);

    const rows = activeOffers.rows as Array<{
      id: string;
      family_id: string;
      child_id: string;
      owner_id: string | null;
      offer_expires_at: string;
      reference: string;
    }>;

    for (const row of rows) {
      const expiresAt = new Date(row.offer_expires_at);
      const reminderPoint = subtractWorkingDays(expiresAt, 2, openDays, holidays);
      if (now.getTime() < reminderPoint.getTime()) continue;

      await tx
        .update(applications)
        .set({ offerExpiryRemindedAt: now, updatedAt: now })
        .where(eq(applications.id, row.id));

      const [childRow] = await tx
        .select({ name: children.name })
        .from(children)
        .where(eq(children.id, row.child_id))
        .limit(1);
      const childName = childRow?.name ?? "Child";

      const workingDaysLeft = countWorkingDaysBetween(now, expiresAt, cal);
      const whenText =
        workingDaysLeft <= 0
          ? "today"
          : workingDaysLeft === 1
            ? "tomorrow"
            : `in ${workingDaysLeft} working days`;

      const expiryLabel = expiresAt.toISOString().slice(0, 10);
      if (row.owner_id) {
        const taskTitle = `Offer expires ${whenText} for ${childName} (${expiryLabel})`;
        const [existingTask] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.applicationId, row.id),
              eq(tasks.status, "open"),
              eq(tasks.taskKind, "offer_expiry_reminder")
            )
          )
          .limit(1);

        if (!existingTask) {
          // Due at the next working time (or 1 working hr if inside working hours), never after offer ends (Item 16)
          const candidateDue = isWithinWorkingHours(now, cal)
            ? addWorkingMinutes(now, 60, cal)
            : getNextWorkingOpenTime(now, cal);
          const reminderDueAt = new Date(
            Math.min(candidateDue.getTime(), expiresAt.getTime())
          );
          await tx.insert(tasks).values({
            familyId: row.family_id,
            applicationId: row.id,
            type: "call",
            title: taskTitle,
            dueAt: reminderDueAt,
            ownerId: row.owner_id,
            status: "open",
            taskKind: "offer_expiry_reminder",
          });
        }
      }

      await tx.insert(activities).values({
        familyId: row.family_id,
        applicationId: row.id,
        type: "system",
        direction: "internal",
        summary: `Offer expiry reminder for ${childName} (expires ${whenText})`,
        body: `Reminder created for the owner: ${childName}'s offer (${row.reference}) expires ${whenText} (${expiryLabel}).`,
        metadata: {
          kind: "offer_expiry_reminder",
          offerExpiresAt: row.offer_expires_at,
          workingDaysLeft,
        },
      });

      remindedApplicationIds.push(row.id);
    }
  });

  for (const appId of remindedApplicationIds) {
    await logAudit({
      action: "application.offer_expiry_reminder",
      entityType: "application",
      entityId: appId,
      afterJson: { remindedAt: now.toISOString() },
    });
  }

  return { remindedCount: remindedApplicationIds.length, remindedApplicationIds };
}

/**
 * Runs all scheduled maintenance jobs idempotently:
 * 1) Expired offers -> lapse & release place
 * 2) Active offers within 2 working days -> reminder with real working days left
 * 3) Unanswered enquiries at >= warning threshold -> in-app warning to Head of Admissions
 * 4) Upcoming task reminders + stalled applications (default 7 days)
 */
export async function processOfferMaintenance(now = new Date()) {
  const lapsed = await processExpiredOffers(now);
  const reminded = await sendOfferExpiryReminders(now);
  const slaWarnings = await processResponseClockWarnings(now);
  const tasksAndStalled = await processTaskRemindersAndStalledLeads(now);
  return { lapsed, reminded, slaWarnings, tasksAndStalled };
}

async function checkRequiredDocumentsForStage(
  tx: DbOrTx,
  params: {
    applicationId: string;
    childName: string;
    sectionSlug: string | null;
    targetStage: "application_complete" | "interview_or_assessment" | "offer_issued";
  }
): Promise<void> {
  const stageRank = getStageIndex(params.targetStage);
  const allDocTypes = await tx
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.isActive, true))
    .orderBy(asc(documentTypes.sortOrder));

  const requiredTypes = allDocTypes.filter((dt) => {
    if (!dt.requiredBeforeStage) return false;
    const reqIdx = getStageIndex(dt.requiredBeforeStage);
    if (reqIdx < 0 || reqIdx > stageRank) return false;
    if (
      params.sectionSlug &&
      Array.isArray(dt.exemptSectionSlugs) &&
      dt.exemptSectionSlugs.includes(params.sectionSlug)
    ) {
      return false;
    }
    return true;
  });

  if (requiredTypes.length === 0) return;

  const currentDocs = await tx
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.applicationId, params.applicationId),
        eq(documents.isCurrent, true)
      )
    );
  const docByType = new Map(currentDocs.map((d) => [d.documentTypeId, d]));

  const needsVerified = params.targetStage === "offer_issued";

  for (const dt of requiredTypes) {
    const doc = docByType.get(dt.id);
    if (needsVerified) {
      if (!doc || doc.status !== "verified" || !doc.storagePath) {
        throw new StageRuleError(
          `Verify ${params.childName}'s ${dt.name.toLowerCase()} before issuing an offer.`,
          "MISSING_VERIFIED_DOCUMENT",
          { documentTypeId: dt.id, documentTypeName: dt.name }
        );
      }
    } else {
      const isUploaded =
        Boolean(doc?.storagePath) &&
        (doc?.status === "pending" || doc?.status === "verified");
      if (!isUploaded) {
        throw new StageRuleError(
          `Add ${params.childName}'s ${dt.name.toLowerCase()} first.`,
          "MISSING_UPLOADED_DOCUMENT",
          { documentTypeId: dt.id, documentTypeName: dt.name }
        );
      }
    }
  }
}

function assertCanMoveApplication(
  actor: SessionUser,
  appOwnerId: string | null,
  familyOwnerId: string | null
) {
  if (!hasCapability(actor.role, "pipeline.move_stage")) {
    throw new ForbiddenError("You do not have permission to move pipeline stages.");
  }
  if (actor.role === "admissions_officer") {
    const owner = appOwnerId ?? familyOwnerId;
    if (!owner) {
      throw new ForbiddenError(
        "Unassigned families are view-only until assigned to an officer."
      );
    }
    if (owner !== actor.id) {
      throw new ForbiddenError(
        "You can only edit or move stages for families assigned to you."
      );
    }
  }
}

/**
 * Updates a child's name, current school, grade, and/or intake on an application.
 * Assigned officer, Head of Admissions, and Super Admin only.
 * If a place is held (Offer issued / Accepted / Enrolled) or the child is Waitlisted,
 * changing grade or intake releases/re-checks capacity and waitlist position atomically in one transaction.
 */
export async function updateChildApplicationDetails(params: {
  applicationId: string;
  childName?: string;
  currentSchool?: string | null;
  gradeId?: string;
  intakeId?: string;
  actor: SessionUser;
}): Promise<{
  applicationId: string;
  familyId: string;
  changes: string[];
  waitlistPrompt: WaitlistPrompt | null;
}> {
  await processOfferMaintenance();
  const now = new Date();

  const out = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        app: applications,
        familyOwnerId: families.ownerId,
        childName: children.name,
        currentSchool: children.currentSchool,
        oldGradeName: grades.name,
        oldIntakeName: intakes.name,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(grades, eq(grades.id, applications.gradeId))
      .leftJoin(intakes, eq(intakes.id, applications.intakeId))
      .where(eq(applications.id, params.applicationId))
      .limit(1);

    if (!row) throw new NotFoundError("Application not found.");
    const app = row.app;
    assertCanMoveApplication(params.actor, app.ownerId, row.familyOwnerId);

    if (app.stage === "closed_duplicate") {
      throw new StageRuleError("Cannot edit a closed duplicate application.");
    }

    const changes: string[] = [];
    let waitlistPrompt: WaitlistPrompt | null = null;

    // 1. Child name & current school
    const nextChildName =
      params.childName !== undefined ? params.childName.trim() : row.childName;
    if (!nextChildName) {
      throw new StageRuleError("Child's name is required.");
    }
    const nextSchool =
      params.currentSchool !== undefined
        ? params.currentSchool?.trim() || null
        : row.currentSchool;

    if (nextChildName !== row.childName) {
      changes.push(`Name: ${row.childName} -> ${nextChildName}`);
    }
    if ((nextSchool ?? "") !== (row.currentSchool ?? "")) {
      changes.push(
        `Current school: ${row.currentSchool ?? "None"} -> ${nextSchool ?? "None"}`
      );
    }

    if (nextChildName !== row.childName || nextSchool !== row.currentSchool) {
      await tx
        .update(children)
        .set({ name: nextChildName, currentSchool: nextSchool, updatedAt: now })
        .where(eq(children.id, app.childId));
    }

    // 2. Grade & Intake
    let nextGradeId = app.gradeId;
    let nextSectionId = app.sectionId;
    let nextGradeName = row.oldGradeName;
    let nextGradeNotSure = app.gradeNotSure;

    if (params.gradeId && params.gradeId !== app.gradeId) {
      const [gRow] = await tx
        .select({ id: grades.id, name: grades.name, sectionId: grades.sectionId })
        .from(grades)
        .where(and(eq(grades.id, params.gradeId), eq(grades.isActive, true)))
        .limit(1);
      if (!gRow) throw new StageRuleError("Choose a valid grade.");
      nextGradeId = gRow.id;
      nextSectionId = gRow.sectionId;
      nextGradeName = gRow.name;
      nextGradeNotSure = false;
      changes.push(
        `Grade: ${row.oldGradeName ?? (app.gradeNotSure ? "Not sure yet" : "Not chosen")} -> ${gRow.name}`
      );
    } else if (params.gradeId && app.gradeNotSure) {
      nextGradeNotSure = false;
    }

    let nextIntakeId = app.intakeId;
    let nextIntakeName = row.oldIntakeName;
    let nextIntakeNotSure = app.intakeNotSure;

    if (params.intakeId && params.intakeId !== app.intakeId) {
      const [iRow] = await tx
        .select({ id: intakes.id, name: intakes.name })
        .from(intakes)
        .where(and(eq(intakes.id, params.intakeId), eq(intakes.isActive, true)))
        .limit(1);
      if (!iRow) throw new StageRuleError("Choose a valid intake.");
      nextIntakeId = iRow.id;
      nextIntakeName = iRow.name;
      nextIntakeNotSure = false;
      changes.push(
        `Intake: ${row.oldIntakeName ?? (app.intakeNotSure ? "Not sure yet" : "Not chosen")} -> ${iRow.name}`
      );
    } else if (params.intakeId && app.intakeNotSure) {
      nextIntakeNotSure = false;
    }

    const gradeOrIntakeChanged =
      nextGradeId !== app.gradeId || nextIntakeId !== app.intakeId;

    const holdsPlace =
      app.stage === "accepted" ||
      app.stage === "enrolled" ||
      (app.stage === "offer_issued" && app.offerLapsedAt === null);

    let newWaitlistPos = app.waitlistPosition;
    let newWaitlistedAt = app.waitlistedAt;

    if (gradeOrIntakeChanged) {
      if (holdsPlace) {
        if (!nextGradeId || !nextIntakeId) {
          throw new StageRuleError("Grade and intake are required while holding a place.");
        }
        const newCap = await syncCapacityForGradeIntake(tx, nextIntakeId, nextGradeId);
        if (newCap.available <= 0) {
          throw new StageRuleError(
            `No places left in ${nextGradeName ?? "that grade"} (${nextIntakeName ?? "that intake"}). Cannot move a held or enrolled place into a full grade.`,
            "GRADE_FULL",
            { capacity: newCap }
          );
        }
      } else if (app.stage === "waitlisted") {
        if (!nextGradeId || !nextIntakeId) {
          throw new StageRuleError("Grade and intake are required while waitlisted.");
        }
        const maxPosRes = await tx.execute(sql`
          SELECT COALESCE(MAX(waitlist_position), 0)::int AS max_pos
          FROM applications
          WHERE intake_id = ${nextIntakeId}
            AND grade_id = ${nextGradeId}
            AND stage = 'waitlisted'
            AND id <> ${app.id}
        `);
        const maxPos = Number(
          (maxPosRes.rows as Array<{ max_pos: number }>)[0]?.max_pos ?? 0
        );
        newWaitlistPos = maxPos + 1;
        newWaitlistedAt = now;
        changes.push(`Waitlist position: #${app.waitlistPosition ?? 1} -> #${newWaitlistPos}`);
      }
    }

    if (
      gradeOrIntakeChanged ||
      nextGradeNotSure !== app.gradeNotSure ||
      nextIntakeNotSure !== app.intakeNotSure
    ) {
      await tx
        .update(applications)
        .set({
          gradeId: nextGradeId,
          sectionId: nextSectionId,
          gradeNotSure: nextGradeNotSure,
          intakeId: nextIntakeId,
          intakeNotSure: nextIntakeNotSure,
          waitlistPosition: newWaitlistPos,
          waitlistedAt: newWaitlistedAt,
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(eq(applications.id, app.id));
    }

    if (gradeOrIntakeChanged && holdsPlace) {
      if (app.intakeId && app.gradeId) {
        await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
        waitlistPrompt = await notifyNextWaitlistedOnPlaceOpened(tx, {
          intakeId: app.intakeId,
          gradeId: app.gradeId,
          actor: params.actor,
          now,
        });
      }
      if (nextIntakeId && nextGradeId) {
        await syncCapacityForGradeIntake(tx, nextIntakeId, nextGradeId);
      }
    }

    if (changes.length > 0) {
      await tx.insert(activities).values({
        familyId: app.familyId,
        applicationId: app.id,
        type: "system",
        direction: "internal",
        summary: `Updated child details for ${nextChildName}`,
        body: changes.join("\n"),
        createdBy: params.actor.id,
        createdAt: now,
        metadata: { kind: "child_updated", changes },
      });
    }

    return {
      applicationId: app.id,
      familyId: app.familyId,
      changes,
      waitlistPrompt,
      before: {
        childName: row.childName,
        currentSchool: row.currentSchool,
        gradeId: app.gradeId,
        intakeId: app.intakeId,
      },
      after: {
        childName: nextChildName,
        currentSchool: nextSchool,
        gradeId: nextGradeId,
        intakeId: nextIntakeId,
      },
    };
  });

  if (out.changes.length > 0) {
    await logAudit({
      userId: params.actor.id,
      userEmail: params.actor.email,
      userRole: params.actor.role,
      action: "application.child_updated",
      entityType: "application",
      entityId: out.applicationId,
      beforeJson: out.before,
      afterJson: out.after,
    });
    // Rebuild unedited waiting sequence drafts so newly added child name / grade / intake fills in
    await rebuildWaitingSequenceDraftsForApplication(out.applicationId);
  }

  return {
    applicationId: out.applicationId,
    familyId: out.familyId,
    changes: out.changes,
    waitlistPrompt: out.waitlistPrompt,
  };
}

/**
 * The ONE service that owns every stage transition in PREMIUM EDUCATIONAL INSTITUTION CRM (PIP-03).
 */
export async function moveApplicationStage(input: MoveStageInput): Promise<MoveStageResult> {
  await processOfferMaintenance();
  const now = new Date();

  const result = await db.transaction(async (tx) => {
    const [appRow] = await tx
      .select({
        app: applications,
        familyOwnerId: families.ownerId,
        familyDisplayName: families.displayName,
        childName: children.name,
        sectionSlug: sections.slug,
        gradeName: grades.name,
        intakeName: intakes.name,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(sections, eq(sections.id, applications.sectionId))
      .leftJoin(grades, eq(grades.id, applications.gradeId))
      .leftJoin(intakes, eq(intakes.id, applications.intakeId))
      .where(eq(applications.id, input.applicationId))
      .limit(1);

    if (!appRow) {
      throw new NotFoundError("Application not found.");
    }

    const app = appRow.app;
    assertCanMoveApplication(input.actor, app.ownerId, appRow.familyOwnerId);

    if (app.stage === "closed_duplicate") {
      throw new StageRuleError(
        "This application is closed as a duplicate and cannot be moved in the pipeline."
      );
    }

    if (app.stage === input.toStage) {
      throw new StageRuleError(
        `${appRow.childName} is already at ${formatStageLabel(app.stage)}.`
      );
    }

    // Apply inline grade/intake if provided (e.g. from MoveStageModal when missing)
    let effectiveGradeId = app.gradeId;
    let effectiveSectionId = app.sectionId;
    let effectiveSectionSlug = appRow.sectionSlug;
    let effectiveGradeName = appRow.gradeName;
    let effectiveGradeNotSure = app.gradeNotSure;
    let effectiveIntakeId = app.intakeId;
    let effectiveIntakeName = appRow.intakeName;
    let effectiveIntakeNotSure = app.intakeNotSure;

    const inlineDetailChanges: string[] = [];
    if (input.gradeId && input.gradeId !== app.gradeId) {
      const [gRow] = await tx
        .select({
          id: grades.id,
          name: grades.name,
          sectionId: grades.sectionId,
          sectionSlug: sections.slug,
        })
        .from(grades)
        .innerJoin(sections, eq(sections.id, grades.sectionId))
        .where(and(eq(grades.id, input.gradeId), eq(grades.isActive, true)))
        .limit(1);
      if (!gRow) throw new StageRuleError("Choose a valid grade.");
      inlineDetailChanges.push(
        `Grade: ${appRow.gradeName ?? (app.gradeNotSure ? "Not sure yet" : "Not chosen")} -> ${gRow.name}`
      );
      effectiveGradeId = gRow.id;
      effectiveSectionId = gRow.sectionId;
      effectiveSectionSlug = gRow.sectionSlug;
      effectiveGradeName = gRow.name;
      effectiveGradeNotSure = false;
    } else if (input.gradeId && app.gradeNotSure) {
      effectiveGradeNotSure = false;
    }

    if (input.intakeId && input.intakeId !== app.intakeId) {
      const [iRow] = await tx
        .select({ id: intakes.id, name: intakes.name })
        .from(intakes)
        .where(and(eq(intakes.id, input.intakeId), eq(intakes.isActive, true)))
        .limit(1);
      if (!iRow) throw new StageRuleError("Choose a valid intake.");
      inlineDetailChanges.push(
        `Intake: ${appRow.intakeName ?? (app.intakeNotSure ? "Not sure yet" : "Not chosen")} -> ${iRow.name}`
      );
      effectiveIntakeId = iRow.id;
      effectiveIntakeName = iRow.name;
      effectiveIntakeNotSure = false;
    } else if (input.intakeId && app.intakeNotSure) {
      effectiveIntakeNotSure = false;
    }

    const fromStage = app.stage;
    const toStage = input.toStage;
    const fromIdx = getStageIndex(fromStage);
    const toIdx = getStageIndex(toStage);

    let waitlistPrompt: WaitlistPrompt | null = null;
    let capacitySummary: CapacitySummary | null = null;
    let newWaitlistPosition: number | null = app.waitlistPosition;
    let changeReason = input.reason?.trim() || null;

    // ─── EXIT: WAITLISTED ────────────────────────────────────────
    if (toStage === "waitlisted") {
      if (!canEnterWaitlistFrom(fromStage)) {
        throw new StageRuleError(
          "An application can only be waitlisted from Qualified onwards."
        );
      }
      if (
        !effectiveGradeId ||
        !effectiveIntakeId ||
        effectiveGradeNotSure ||
        effectiveIntakeNotSure
      ) {
        throw new StageRuleError(
          `Choose a grade and intake for ${appRow.childName} before waitlisting.`
        );
      }

      const maxPosRes = await tx.execute(sql`
        SELECT COALESCE(MAX(waitlist_position), 0)::int AS max_pos
        FROM applications
        WHERE intake_id = ${effectiveIntakeId}
          AND grade_id = ${effectiveGradeId}
          AND stage = 'waitlisted'
      `);
      const maxPos = Number(
        (maxPosRes.rows as Array<{ max_pos: number }>)[0]?.max_pos ?? 0
      );
      newWaitlistPosition = maxPos + 1;

      const heldPlaceBefore =
        fromStage === "accepted" ||
        (fromStage === "offer_issued" && app.offerLapsedAt === null);

      await tx
        .update(applications)
        .set({
          stage: "waitlisted",
          gradeId: effectiveGradeId,
          sectionId: effectiveSectionId,
          gradeNotSure: effectiveGradeNotSure,
          intakeId: effectiveIntakeId,
          intakeNotSure: effectiveIntakeNotSure,
          preExitStage: fromStage,
          waitlistPosition: newWaitlistPosition,
          waitlistedAt: now,
          offerLapsedAt: null,
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(eq(applications.id, app.id));

      if (heldPlaceBefore && app.intakeId && app.gradeId) {
        capacitySummary = await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
        waitlistPrompt = await notifyNextWaitlistedOnPlaceOpened(tx, {
          intakeId: app.intakeId,
          gradeId: app.gradeId,
          actor: input.actor,
          now,
        });
      }

      await ensureApplicationHasNextStep(tx, {
        applicationId: app.id,
        familyId: app.familyId,
        childName: appRow.childName,
        stage: "waitlisted",
        ownerId: app.ownerId ?? appRow.familyOwnerId,
        fallbackOwnerId: input.actor.id,
        now,
      });

      await recordStageAuditAndTimeline(tx, {
        applicationId: app.id,
        familyId: app.familyId,
        childName: appRow.childName,
        reference: app.reference,
        fromStage,
        toStage,
        actor: input.actor,
        reason: changeReason ?? `Added to waitlist (#${newWaitlistPosition})`,
        now,
      });

      return {
        applicationId: app.id,
        familyId: app.familyId,
        fromStage,
        toStage,
        waitlistPosition: newWaitlistPosition,
        waitlistPrompt,
        capacity: capacitySummary,
      };
    }

    // ─── EXIT: LOST ──────────────────────────────────────────────
    if (toStage === "lost") {
      if (!canEnterLostFrom(fromStage)) {
        throw new StageRuleError(
          `Cannot move ${appRow.childName} from ${formatStageLabel(fromStage)} to Lost.`
        );
      }
      if (!input.lostReasonId) {
        throw new StageRuleError("Choose a reason before marking as Lost.");
      }

      const [reasonRow] = await tx
        .select()
        .from(lostReasons)
        .where(and(eq(lostReasons.id, input.lostReasonId), eq(lostReasons.isActive, true)))
        .limit(1);

      if (!reasonRow) {
        throw new StageRuleError("Choose a valid lost reason.");
      }
      const trimmedNote = input.lostReasonNote?.trim() ?? "";
      if (reasonRow.requiresNote && !trimmedNote) {
        throw new StageRuleError("Add a short note when choosing 'Other' as the lost reason.");
      }

      const heldPlaceBefore =
        fromStage === "accepted" ||
        (fromStage === "offer_issued" && app.offerLapsedAt === null);

      const preExit =
        fromStage === "waitlisted"
          ? app.preExitStage ?? "qualified"
          : fromStage;

      await tx
        .update(applications)
        .set({
          stage: "lost",
          preExitStage: preExit,
          lostReasonId: reasonRow.id,
          lostReasonNote: trimmedNote || null,
          waitlistPosition: null,
          waitlistedAt: null,
          offerLapsedAt: null,
          closedAt: now,
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(eq(applications.id, app.id));

      // Close open next steps on this application when it becomes Lost (item 7)
      await tx
        .update(tasks)
        .set({
          status: "cancelled",
          outcome: "Closed automatically when application was marked Lost",
          completedAt: now,
        })
        .where(and(eq(tasks.applicationId, app.id), eq(tasks.status, "open")));

      // Remove any SLA pre-breach warning when closed as Lost (Milestone 4 review item 2)
      await clearSlaWarningsForApplications(tx, [app.id], false);

      if (heldPlaceBefore && app.intakeId && app.gradeId) {
        capacitySummary = await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
        waitlistPrompt = await notifyNextWaitlistedOnPlaceOpened(tx, {
          intakeId: app.intakeId,
          gradeId: app.gradeId,
          actor: input.actor,
          now,
        });
      }

      const fullReason = trimmedNote ? `${reasonRow.label}: ${trimmedNote}` : reasonRow.label;
      await recordStageAuditAndTimeline(tx, {
        applicationId: app.id,
        familyId: app.familyId,
        childName: appRow.childName,
        reference: app.reference,
        fromStage,
        toStage,
        actor: input.actor,
        reason: fullReason,
        now,
      });

      return {
        applicationId: app.id,
        familyId: app.familyId,
        fromStage,
        toStage,
        waitlistPosition: null,
        waitlistPrompt,
        capacity: capacitySummary,
      };
    }

    // ─── MAIN 9 STAGES: MUST BE SINGLE-STEP FORWARD OR BACKWARD ──
    if (!isMainPipelineStage(fromStage) || !isMainPipelineStage(toStage)) {
      throw new StageRuleError(
        "Use Reopen to return a Waitlisted or Lost application to the pipeline."
      );
    }

    const delta = toIdx - fromIdx;
    if (delta !== 1 && delta !== -1) {
      throw new StageRuleError(
        "Applications can only move one stage at a time. Stages cannot be skipped.",
        "STAGE_SKIP_NOT_ALLOWED"
      );
    }

    // ─── BACKWARD MOVE (1 STAGE) ─────────────────────────────────
    if (delta === -1) {
      if (input.actor.role !== "super_admin" && input.actor.role !== "head_of_admissions") {
        throw new ForbiddenError(
          "Only the Head of Admissions or Super Admin can move an application back a stage."
        );
      }
      if (!changeReason) {
        throw new StageRuleError("Enter a reason for moving this application back a stage.");
      }

      const updateValues: Partial<typeof applications.$inferInsert> = {
        stage: toStage,
        updatedAt: now,
        lastActivityAt: now,
      };

      if (fromStage === "offer_issued" && toStage === "interview_or_assessment") {
        const heldPlaceBefore = app.offerLapsedAt === null;
        updateValues.offerIssuedAt = null;
        updateValues.offerExpiresAt = null;
        updateValues.offerLapsedAt = null;
        updateValues.offerExpiryRemindedAt = null;

        await tx.update(applications).set(updateValues).where(eq(applications.id, app.id));
        if (heldPlaceBefore && app.intakeId && app.gradeId) {
          capacitySummary = await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
          waitlistPrompt = await notifyNextWaitlistedOnPlaceOpened(tx, {
            intakeId: app.intakeId,
            gradeId: app.gradeId,
            actor: input.actor,
            now,
          });
        }
      } else if (fromStage === "accepted" && toStage === "offer_issued") {
        updateValues.acceptedAt = null;
        updateValues.acceptanceMethod = null;
        updateValues.acceptanceFeePaid = false;

        if (input.offerExpiresAt) {
          const parsedExpiry = new Date(input.offerExpiresAt);
          if (Number.isNaN(parsedExpiry.getTime()) || parsedExpiry <= now) {
            throw new StageRuleError("Choose a future offer expiry date.");
          }
          updateValues.offerExpiresAt = parsedExpiry;
          updateValues.offerLapsedAt = null;
          updateValues.offerExpiryRemindedAt = null;
        } else if (!app.offerExpiresAt || app.offerExpiresAt <= now) {
          throw new StageRuleError(
            "The previous offer expiry date has passed. Set a new future expiry date to move back to Offer issued."
          );
        }

        await tx.update(applications).set(updateValues).where(eq(applications.id, app.id));
        if (app.intakeId && app.gradeId) {
          capacitySummary = await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
        }
      } else if (fromStage === "enrolled" && toStage === "accepted") {
        const prevAdm = app.admissionNumber;
        updateValues.admissionNumber = null;
        updateValues.closedAt = null;
        if (prevAdm) {
          changeReason = `${changeReason} (cleared admission number ${prevAdm})`;
        }

        await tx.update(applications).set(updateValues).where(eq(applications.id, app.id));
        if (app.intakeId && app.gradeId) {
          capacitySummary = await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
        }
      } else {
        await tx.update(applications).set(updateValues).where(eq(applications.id, app.id));
      }

      // Guarantee open applications moved back (e.g. from Enrolled) always have a dated next step (Item 7)
      await ensureApplicationHasNextStep(tx, {
        applicationId: app.id,
        familyId: app.familyId,
        childName: appRow.childName,
        stage: toStage,
        ownerId: app.ownerId ?? appRow.familyOwnerId,
        fallbackOwnerId: input.actor.id,
        now,
      });

      await recordStageAuditAndTimeline(tx, {
        applicationId: app.id,
        familyId: app.familyId,
        childName: appRow.childName,
        reference: app.reference,
        fromStage,
        toStage,
        actor: input.actor,
        reason: `Moved back: ${changeReason}`,
        now,
      });

      return {
        applicationId: app.id,
        familyId: app.familyId,
        fromStage,
        toStage,
        waitlistPosition: null,
        waitlistPrompt,
        capacity: capacitySummary,
      };
    }

    // ─── FORWARD MOVE (1 STAGE) ──────────────────────────────────
    const updateValues: Partial<typeof applications.$inferInsert> = {
      stage: toStage,
      gradeId: effectiveGradeId,
      sectionId: effectiveSectionId,
      gradeNotSure: effectiveGradeNotSure,
      intakeId: effectiveIntakeId,
      intakeNotSure: effectiveIntakeNotSure,
      updatedAt: now,
      lastActivityAt: now,
    };

    if (toStage === "contacted") {
      // Moving a stage NEVER stops the response clock by itself (Milestone 4 review item 3).
      // Only a logged Answered call, meeting, or attended visit stops the clock.
    } else if (toStage === "qualified") {
      if (
        !effectiveGradeId ||
        !effectiveIntakeId ||
        effectiveGradeNotSure ||
        effectiveIntakeNotSure
      ) {
        throw new StageRuleError(
          `Choose a specific grade and intake for ${appRow.childName} before moving to Qualified.`
        );
      }
    } else if (toStage === "application_started") {
      if (
        !effectiveGradeId ||
        !effectiveIntakeId ||
        effectiveGradeNotSure ||
        effectiveIntakeNotSure
      ) {
        throw new StageRuleError(
          `Choose a grade and intake for ${appRow.childName} first.`
        );
      }
    } else if (toStage === "application_complete") {
      await checkRequiredDocumentsForStage(tx, {
        applicationId: app.id,
        childName: appRow.childName,
        sectionSlug: effectiveSectionSlug,
        targetStage: "application_complete",
      });
    } else if (toStage === "interview_or_assessment") {
      await checkRequiredDocumentsForStage(tx, {
        applicationId: app.id,
        childName: appRow.childName,
        sectionSlug: effectiveSectionSlug,
        targetStage: "interview_or_assessment",
      });
    } else if (toStage === "offer_issued") {
      if (
        !effectiveGradeId ||
        !effectiveIntakeId ||
        effectiveGradeNotSure ||
        effectiveIntakeNotSure
      ) {
        throw new StageRuleError(
          `Choose a grade and intake for ${appRow.childName} first.`
        );
      }

      // 1. Assessment check (must exist, latest must NOT be 'not_admitted' — no override)
      const [latestAssessment] = await tx
        .select()
        .from(assessmentResults)
        .where(eq(assessmentResults.applicationId, app.id))
        .orderBy(desc(assessmentResults.createdAt))
        .limit(1);

      if (!latestAssessment) {
        throw new StageRuleError(
          `Record an assessment result for ${appRow.childName} before issuing an offer.`,
          "MISSING_ASSESSMENT"
        );
      }
      if (latestAssessment.recommendation === "not_admitted") {
        throw new StageRuleError(
          `Cannot issue an offer while ${appRow.childName}'s latest assessment is 'Not admitted'. Record a newer assessment if the decision has changed.`,
          "ASSESSMENT_NOT_ADMITTED"
        );
      }

      // 2. Documents check (all required docs up to offer_issued must be VERIFIED)
      await checkRequiredDocumentsForStage(tx, {
        applicationId: app.id,
        childName: appRow.childName,
        sectionSlug: effectiveSectionSlug,
        targetStage: "offer_issued",
      });

      // 3. Offer expiry date required and must be in the future
      if (!input.offerExpiresAt) {
        throw new StageRuleError("Set an offer expiry date before issuing an offer.");
      }
      const expiresAt = new Date(input.offerExpiresAt);
      if (Number.isNaN(expiresAt.getTime()) || expiresAt <= now) {
        throw new StageRuleError("Offer expiry date must be in the future.");
      }

      // 4. Capacity check (locked)
      const capBefore = await syncCapacityForGradeIntake(tx, effectiveIntakeId, effectiveGradeId);
      if (capBefore.available <= 0) {
        throw new StageRuleError(
          `No places left in ${effectiveGradeName ?? "this grade"} (${effectiveIntakeName ?? "this intake"}). Move ${appRow.childName} to Waitlisted instead.`,
          "GRADE_FULL",
          { capacity: capBefore }
        );
      }

      // 5. Waitlist bypass check (item 9): if others are waiting, warn & require a reason
      const bypassNote = await checkWaitlistBypass(tx, {
        applicationId: app.id,
        intakeId: effectiveIntakeId,
        gradeId: effectiveGradeId,
        waitlistBypassReason: input.waitlistBypassReason,
        actor: input.actor,
      });

      updateValues.offerIssuedAt = now;
      updateValues.offerExpiresAt = expiresAt;
      updateValues.offerLapsedAt = null;
      updateValues.offerExpiryRemindedAt = null;
      changeReason = bypassNote
        ? `Offer issued (expires ${expiresAt.toISOString().slice(0, 10)}) — ${bypassNote}`
        : `Offer issued (expires ${expiresAt.toISOString().slice(0, 10)})`;
    } else if (toStage === "accepted") {
      if (app.offerLapsedAt !== null || (app.offerExpiresAt && app.offerExpiresAt <= now)) {
        throw new StageRuleError(
          `This offer has lapsed and its reserved place was released. Extend the offer first (if a place is free) or close as Lost.`,
          "OFFER_LAPSED"
        );
      }
      const method = input.acceptanceMethod?.trim() ?? "";
      if (!method || !VALID_ACCEPTANCE_METHODS.has(method)) {
        throw new StageRuleError(
          "Choose a valid acceptance method from the list."
        );
      }
      const acceptedAt = input.acceptedAt ? new Date(input.acceptedAt) : now;
      if (Number.isNaN(acceptedAt.getTime())) {
        throw new StageRuleError("Enter a valid acceptance date.");
      }
      if (acceptedAt.getTime() > now.getTime() + 60_000) {
        throw new StageRuleError("Acceptance date cannot be in the future.");
      }
      updateValues.acceptedAt = acceptedAt;
      updateValues.acceptanceMethod = method;
      updateValues.acceptanceFeePaid = Boolean(input.acceptanceFeePaid);
      changeReason = `Accepted (${method}${updateValues.acceptanceFeePaid ? ", acceptance fee paid" : ", acceptance fee not yet paid"})`;
    } else if (toStage === "enrolled") {
      const admNo = input.admissionNumber?.trim() ?? "";
      if (!admNo) {
        throw new StageRuleError(
          "Enter the admission number from OnlineSMIS before marking Enrolled. PREMIUM EDUCATIONAL INSTITUTION CRM never generates admission numbers."
        );
      }

      const [patternSetting] = await tx
        .select()
        .from(systemSettings)
        .where(eq(systemSettings.key, "admission_number_pattern"))
        .limit(1);

      const patternStr =
        typeof patternSetting?.value === "string"
          ? patternSetting.value.trim()
          : typeof (patternSetting?.value as { pattern?: string } | null)?.pattern === "string"
            ? String((patternSetting?.value as { pattern?: string }).pattern).trim()
            : "";

      if (patternStr) {
        let regex: RegExp;
        try {
          regex = new RegExp(patternStr);
        } catch {
          throw new StageRuleError(
            "The configured admission number pattern in Settings is invalid. Ask a Super Admin to fix it."
          );
        }
        if (!regex.test(admNo)) {
          throw new StageRuleError(
            `Admission number '${admNo}' does not match the school's OnlineSMIS format (${patternStr}).`,
            "INVALID_ADMISSION_NUMBER"
          );
        }
      }

      // Case-insensitive uniqueness check (item 5)
      const [dupAdm] = await tx
        .select({ id: applications.id, reference: applications.reference })
        .from(applications)
        .where(
          and(
            sql`LOWER(BTRIM(${applications.admissionNumber})) = LOWER(${admNo})`,
            ne(applications.id, app.id),
            ne(applications.stage, "closed_duplicate")
          )
        )
        .limit(1);

      if (dupAdm) {
        throw new StageRuleError(
          `Admission number '${admNo}' is already recorded on application ${dupAdm.reference}.`,
          "DUPLICATE_ADMISSION_NUMBER"
        );
      }

      updateValues.admissionNumber = admNo;
      updateValues.closedAt = now;
      changeReason = `Enrolled with OnlineSMIS admission number ${admNo}`;
    }

    await tx.update(applications).set(updateValues).where(eq(applications.id, app.id));

    if (inlineDetailChanges.length > 0) {
      await tx.insert(activities).values({
        familyId: app.familyId,
        applicationId: app.id,
        type: "system",
        direction: "internal",
        summary: `Updated grade/intake for ${appRow.childName}`,
        body: inlineDetailChanges.join("\n"),
        createdBy: input.actor.id,
        createdAt: now,
        metadata: { kind: "child_updated", changes: inlineDetailChanges },
      });
    }

    // Close open next steps & clear SLA warnings when application becomes Enrolled (items 2 & 7)
    if (toStage === "enrolled") {
      await tx
        .update(tasks)
        .set({
          status: "cancelled",
          outcome: "Closed automatically when learner was Enrolled",
          completedAt: now,
        })
        .where(and(eq(tasks.applicationId, app.id), eq(tasks.status, "open")));
      await clearSlaWarningsForApplications(tx, [app.id], false);
    }

    // If moving an unanswered enquiry out of New and the user chose a call outcome,
    // log the call activity and only stop the clock if outcome === "answered" (Item 3).
    if (
      fromStage === "new" &&
      input.callOutcome &&
      input.callOutcome !== "not_called"
    ) {
      await tx.insert(activities).values({
        familyId: app.familyId,
        applicationId: app.id,
        type: "call",
        direction: "outbound",
        summary:
          input.callSummary?.trim() ||
          (input.callOutcome === "answered"
            ? `Spoke with parent about ${appRow.childName}`
            : `Called parent about ${appRow.childName}`),
        outcome: input.callOutcome,
        createdBy: input.actor.id,
        createdAt: now,
      });
      await recordHumanActivityAndMaybeStopClock(tx, {
        familyId: app.familyId,
        applicationId: app.id,
        activityType: "call",
        outcome: input.callOutcome,
        now,
      });
    }

    // Close old offer reminder / lapse tasks when accepted (Milestone 4 scope #10)
    if (toStage === "accepted") {
      await tx
        .update(tasks)
        .set({
          status: "cancelled",
          outcome: "Closed automatically when offer was Accepted",
          completedAt: now,
        })
        .where(
          and(
            eq(tasks.applicationId, app.id),
            eq(tasks.status, "open"),
            inArray(tasks.taskKind, ["offer_expiry_reminder", "offer_lapsed"])
          )
        );
    }

    // Clear stalled flag on stage move & apply active stage task templates (TSK-04 / TSK-08)
    await tx
      .update(applications)
      .set({ stalledFlaggedAt: null })
      .where(eq(applications.id, app.id));

    await applyStageTaskTemplates(tx, {
      applicationId: app.id,
      familyId: app.familyId,
      childName: appRow.childName,
      stage: toStage,
      ownerId: app.ownerId ?? appRow.familyOwnerId,
      fallbackOwnerId: input.actor.id,
      now,
    });

    await ensureApplicationHasNextStep(tx, {
      applicationId: app.id,
      familyId: app.familyId,
      childName: appRow.childName,
      stage: toStage,
      ownerId: app.ownerId ?? appRow.familyOwnerId,
      fallbackOwnerId: input.actor.id,
      now,
    });

    // Sync capacity after move if relevant
    if (
      (toStage === "offer_issued" || toStage === "accepted" || toStage === "enrolled") &&
      effectiveIntakeId &&
      effectiveGradeId
    ) {
      capacitySummary = await syncCapacityForGradeIntake(tx, effectiveIntakeId, effectiveGradeId);
    }

    await recordStageAuditAndTimeline(tx, {
      applicationId: app.id,
      familyId: app.familyId,
      childName: appRow.childName,
      reference: app.reference,
      fromStage,
      toStage,
      actor: input.actor,
      reason: changeReason,
      now,
    });

    return {
      applicationId: app.id,
      familyId: app.familyId,
      fromStage,
      toStage,
      waitlistPosition: null,
      waitlistPrompt,
      capacity: capacitySummary,
    };
  });

  await logAudit({
    userId: input.actor.id,
    userEmail: input.actor.email,
    userRole: input.actor.role,
    action: "application.stage_changed",
    entityType: "application",
    entityId: result.applicationId,
    beforeJson: { stage: result.fromStage },
    afterJson: {
      stage: result.toStage,
      waitlistPosition: result.waitlistPosition,
      reason: input.reason ?? input.waitlistBypassReason ?? null,
    },
  });

  // Trigger 2-working-day reminder, resolve/generate offer letter PDF & draft offer email (ENR-01 / Item 6 & Review Item 9)
  if (result.toStage === "offer_issued") {
    await sendOfferExpiryReminders();
    const [freshApp] = await db
      .select({ offerExpiresAt: applications.offerExpiresAt })
      .from(applications)
      .where(eq(applications.id, result.applicationId))
      .limit(1);
    if (freshApp?.offerExpiresAt) {
      try {
        const letter = await resolveOrGenerateOfferLetter({
          applicationId: result.applicationId,
          offerExpiresAt: freshApp.offerExpiresAt,
          actor: input.actor,
          isExtension: false,
        });
        await draftOfferEmailOrCallTask({
          applicationId: result.applicationId,
          offerExpiresAt: freshApp.offerExpiresAt,
          attachmentDocumentId: letter.documentId,
          attachmentHasDraftFooter: letter.hasDraftFooter,
          actor: input.actor,
        });
      } catch (err) {
        console.error("Failed to generate offer letter or draft offer email:", err);
      }
    }
  } else if (result.toStage === "accepted" || result.toStage === "enrolled") {
    await cancelOfferDrafts(
      result.applicationId,
      result.toStage === "accepted" ? "Offer was accepted" : "Child was enrolled"
    );
  } else if (result.fromStage === "offer_issued") {
    await cancelOfferDrafts(
      result.applicationId,
      `Application moved from Offer issued to ${result.toStage}`
    );
  } else if (result.toStage === "lost") {
    await cancelOfferDrafts(result.applicationId, "Application marked as Lost");
  }

  // Milestone 6b-2 (Rule 12): Stop active sequence if new stage is closed or outside valid stages
  await stopApplicationSequenceIfInvalidStage(
    result.applicationId,
    result.toStage,
    input.actor.id
  );

  return result;
}

/**
 * Moves an application forward because its form was started or sent (APP-03).
 * The stages in between are recorded one by one, so none is skipped in the funnel, but only
 * the last one creates tasks. Does nothing if the application is already that far, is Waitlisted
 * or Lost, or (for Application complete) still misses a document its form asks for.
 * Never stops the response clock: a form is not a reply from the school.
 */
export async function advanceStageForApplicationForm(
  tx: DbOrTx,
  params: {
    applicationId: string;
    toStage: "application_started" | "application_complete";
    /** Empty when the family did it themselves. */
    actor: SessionUser | null;
    reason: string;
    fallbackOwnerId: string | null;
    now: Date;
  }
): Promise<{ fromStage: ApplicationStage; toStage: ApplicationStage } | null> {
  await tx.execute(
    sql`SELECT id FROM applications WHERE id = ${params.applicationId} FOR UPDATE`
  );
  const [row] = await tx
    .select({
      app: applications,
      familyOwnerId: families.ownerId,
      childName: children.name,
      sectionSlug: sections.slug,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(sections, eq(sections.id, applications.sectionId))
    .where(eq(applications.id, params.applicationId))
    .limit(1);
  if (!row) return null;

  const { app, childName } = row;
  const fromStage = app.stage;
  if (!isMainPipelineStage(fromStage)) return null;
  const fromIdx = getStageIndex(fromStage);
  const toIdx = getStageIndex(params.toStage);
  if (fromIdx >= toIdx) return null;
  if (!app.gradeId || !app.intakeId || app.gradeNotSure || app.intakeNotSure) return null;

  if (params.toStage === "application_complete") {
    try {
      // The form asks for everything needed before the interview, not only for this stage.
      await checkRequiredDocumentsForStage(tx, {
        applicationId: app.id,
        childName,
        sectionSlug: row.sectionSlug,
        targetStage: "interview_or_assessment",
      });
    } catch (err) {
      if (err instanceof StageRuleError) return null;
      throw err;
    }
  }

  for (let idx = fromIdx; idx < toIdx; idx++) {
    await tx.insert(stageChanges).values({
      applicationId: app.id,
      fromStage: MAIN_STAGE_KEYS[idx],
      toStage: MAIN_STAGE_KEYS[idx + 1],
      changedBy: params.actor?.id ?? null,
      reason: params.reason,
      createdAt: new Date(params.now.getTime() + (idx - fromIdx)),
    });
  }

  await tx
    .update(applications)
    .set({
      stage: params.toStage,
      stalledFlaggedAt: null,
      lastActivityAt: params.now,
      updatedAt: params.now,
    })
    .where(eq(applications.id, app.id));

  const passed = MAIN_STAGE_KEYS.slice(fromIdx + 1, toIdx).map(formatStageLabel);
  await tx.insert(activities).values({
    familyId: app.familyId,
    applicationId: app.id,
    type: "stage_change",
    direction: "internal",
    summary: `${childName} moved from ${formatStageLabel(fromStage)} to ${formatStageLabel(params.toStage)}`,
    body: passed.length > 0 ? `${params.reason} Passed through ${passed.join(" and ")}.` : params.reason,
    createdBy: params.actor?.id ?? null,
    createdAt: params.now,
    metadata: { fromStage, toStage: params.toStage, reference: app.reference },
  });

  const ownerId = app.ownerId ?? row.familyOwnerId;
  const fallbackOwnerId = ownerId ?? params.fallbackOwnerId;
  if (fallbackOwnerId) {
    const step = {
      applicationId: app.id,
      familyId: app.familyId,
      childName,
      stage: params.toStage,
      ownerId,
      fallbackOwnerId,
      now: params.now,
    };
    await applyStageTaskTemplates(tx, step);
    await ensureApplicationHasNextStep(tx, step);
  }

  return { fromStage, toStage: params.toStage };
}

/**
 * Extends an active or lapsed offer (PIP-06 / PIP-09).
 * If the offer had lapsed (place was released), re-checks capacity and waitlist bypass rules.
 */
export async function extendOffer(params: {
  applicationId: string;
  offerExpiresAt: string | Date;
  reason?: string;
  waitlistBypassReason?: string;
  actor: SessionUser;
}): Promise<{
  applicationId: string;
  offerExpiresAt: Date;
  wasLapsed: boolean;
  capacity: CapacitySummary | null;
  warning?: string | null;
}> {
  await processOfferMaintenance();
  const now = new Date();
  const newExpiry = new Date(params.offerExpiresAt);
  if (Number.isNaN(newExpiry.getTime()) || newExpiry <= now) {
    throw new StageRuleError("New offer expiry date must be in the future.");
  }

  const out = await db.transaction(async (tx) => {
    const [appRow] = await tx
      .select({
        app: applications,
        familyOwnerId: families.ownerId,
        childName: children.name,
        gradeName: grades.name,
        intakeName: intakes.name,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .innerJoin(children, eq(children.id, applications.childId))
      .leftJoin(grades, eq(grades.id, applications.gradeId))
      .leftJoin(intakes, eq(intakes.id, applications.intakeId))
      .where(eq(applications.id, params.applicationId))
      .limit(1);

    if (!appRow) throw new NotFoundError("Application not found.");
    const app = appRow.app;
    assertCanMoveApplication(params.actor, app.ownerId, appRow.familyOwnerId);

    if (app.stage !== "offer_issued") {
      throw new StageRuleError("Only applications at Offer issued can have their offer extended.");
    }

    const wasLapsed = app.offerLapsedAt !== null;
    let capacitySummary: CapacitySummary | null = null;
    let bypassNote: string | null = null;

    if (wasLapsed && app.intakeId && app.gradeId) {
      const capBefore = await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
      if (capBefore.available <= 0) {
        throw new StageRuleError(
          `No places left in ${appRow.gradeName ?? "this grade"} (${appRow.intakeName ?? "this intake"}). Cannot extend this lapsed offer.`,
          "GRADE_FULL",
          { capacity: capBefore }
        );
      }
      bypassNote = await checkWaitlistBypass(tx, {
        applicationId: app.id,
        intakeId: app.intakeId,
        gradeId: app.gradeId,
        waitlistBypassReason: params.waitlistBypassReason,
        actor: params.actor,
      });
    }

    await tx
      .update(applications)
      .set({
        offerExpiresAt: newExpiry,
        offerLapsedAt: null,
        offerExpiryRemindedAt: null,
        stalledFlaggedAt: null,
        updatedAt: now,
        lastActivityAt: now,
      })
      .where(eq(applications.id, app.id));

    // Close old offer reminder / lapse tasks when extended (Milestone 4 scope #10)
    await tx
      .update(tasks)
      .set({
        status: "cancelled",
        outcome: "Closed automatically when offer was extended",
        completedAt: now,
      })
      .where(
        and(
          eq(tasks.applicationId, app.id),
          eq(tasks.status, "open"),
          inArray(tasks.taskKind, ["offer_expiry_reminder", "offer_lapsed"])
        )
      );

    if (app.intakeId && app.gradeId) {
      capacitySummary = await syncCapacityForGradeIntake(tx, app.intakeId, app.gradeId);
    }

    const bodyParts = [`New expiry date: ${newExpiry.toISOString().slice(0, 10)}`];
    if (params.reason?.trim()) bodyParts.push(params.reason.trim());
    if (bypassNote) bodyParts.push(bypassNote);

    await tx.insert(activities).values({
      familyId: app.familyId,
      applicationId: app.id,
      type: "stage_change",
      direction: "internal",
      summary: wasLapsed
        ? `Extended lapsed offer for ${appRow.childName} (place re-reserved)`
        : `Extended offer expiry for ${appRow.childName}`,
      body: bodyParts.join(" — "),
      createdBy: params.actor.id,
      metadata: {
        kind: "offer_extended",
        wasLapsed,
        offerExpiresAt: newExpiry.toISOString(),
      },
    });

    return {
      applicationId: app.id,
      offerExpiresAt: newExpiry,
      wasLapsed,
      capacity: capacitySummary,
    };
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "application.offer_extended",
    entityType: "application",
    entityId: out.applicationId,
    afterJson: {
      offerExpiresAt: out.offerExpiresAt.toISOString(),
      wasLapsed: out.wasLapsed,
    },
  });

  // Item 6 & Review Item 9: Extending an offer cancels the old draft, reuses any uploaded verified letter
  // (with a warning that it may show the old date) or generates a new offer letter, and drafts a new offer email.
  await cancelOfferDrafts(out.applicationId, "Offer extended with a new expiry date");
  let uploadedLetterWarning: string | null = null;
  try {
    const letter = await resolveOrGenerateOfferLetter({
      applicationId: out.applicationId,
      offerExpiresAt: out.offerExpiresAt,
      actor: params.actor,
      isExtension: true,
    });
    uploadedLetterWarning = letter.uploadedLetterDateWarning ?? null;
    if (uploadedLetterWarning) {
      const [appForFam] = await db
        .select({ familyId: applications.familyId })
        .from(applications)
        .where(eq(applications.id, out.applicationId))
        .limit(1);
      if (appForFam) {
        await db.insert(activities).values({
          familyId: appForFam.familyId,
          applicationId: out.applicationId,
          type: "system",
          direction: "internal",
          summary: "Uploaded offer letter may show the old expiry date",
          body: uploadedLetterWarning,
          createdBy: params.actor.id,
        });
      }
    }
    await draftOfferEmailOrCallTask({
      applicationId: out.applicationId,
      offerExpiresAt: out.offerExpiresAt,
      attachmentDocumentId: letter.documentId,
      attachmentHasDraftFooter: letter.hasDraftFooter,
      actor: params.actor,
    });
  } catch (err) {
    console.error("Failed to regenerate offer letter on extend:", err);
  }

  await sendOfferExpiryReminders();
  return { ...out, warning: uploadedLetterWarning };
}

/**
 * Reopens a Waitlisted or Lost application (PIP-08), keeping full history and ensuring a new open next step (item 7).
 */
export async function reopenApplication(params: {
  applicationId: string;
  note?: string;
  nextStepTitle?: string;
  nextStepDueAt?: string | Date;
  actor: SessionUser;
}): Promise<MoveStageResult> {
  await processOfferMaintenance();
  const now = new Date();

  const out = await db.transaction(async (tx) => {
    const [appRow] = await tx
      .select({
        app: applications,
        familyOwnerId: families.ownerId,
        childName: children.name,
      })
      .from(applications)
      .innerJoin(families, eq(families.id, applications.familyId))
      .innerJoin(children, eq(children.id, applications.childId))
      .where(eq(applications.id, params.applicationId))
      .limit(1);

    if (!appRow) throw new NotFoundError("Application not found.");
    const app = appRow.app;
    assertCanMoveApplication(params.actor, app.ownerId, appRow.familyOwnerId);

    if (app.stage !== "waitlisted" && app.stage !== "lost") {
      throw new StageRuleError("Only Waitlisted or Lost applications can be reopened.");
    }

    const fromStage = app.stage;
    let restoreStage: ApplicationStage = app.preExitStage ?? "new";

    if (!app.preExitStage) {
      const history = await tx
        .select({ fromStage: stageChanges.fromStage, toStage: stageChanges.toStage })
        .from(stageChanges)
        .where(eq(stageChanges.applicationId, app.id))
        .orderBy(desc(stageChanges.createdAt))
        .limit(10);

      for (const h of history) {
        if (h.fromStage && isMainPipelineStage(h.fromStage)) {
          restoreStage = h.fromStage;
          break;
        }
      }
    }

    const restoreIdx = getStageIndex(restoreStage);
    const targetStage: ApplicationStage =
      restoreIdx < 0
        ? "new"
        : restoreIdx > 5
          ? MAIN_STAGE_KEYS[5]
          : MAIN_STAGE_KEYS[restoreIdx];

    // Validate optional next step due date
    let nextDueAt: Date;
    if (params.nextStepDueAt) {
      nextDueAt = new Date(params.nextStepDueAt);
      if (Number.isNaN(nextDueAt.getTime()) || nextDueAt.getTime() <= now.getTime()) {
        throw new StageRuleError("Next step date and time must be in the future.");
      }
    } else {
      const { openDays, holidays } = await loadWorkingCalendar(tx);
      nextDueAt = addWorkingDays(now, 1, openDays, holidays);
    }

    const nextTitle =
      params.nextStepTitle?.trim() ||
      `Follow up on reopened application for ${appRow.childName}`;

    await tx
      .update(applications)
      .set({
        stage: targetStage,
        preExitStage: null,
        lostReasonId: null,
        lostReasonNote: null,
        waitlistPosition: null,
        waitlistedAt: null,
        offerLapsedAt: null,
        closedAt: null,
        updatedAt: now,
        lastActivityAt: now,
      })
      .where(eq(applications.id, app.id));

    // Create a new open next step for the reopened application (item 7)
    const taskOwnerId = app.ownerId ?? appRow.familyOwnerId ?? params.actor.id;
    await tx.insert(tasks).values({
      familyId: app.familyId,
      applicationId: app.id,
      type: "call",
      title: nextTitle,
      dueAt: nextDueAt,
      ownerId: taskOwnerId,
      status: "open",
    });

    await recordStageAuditAndTimeline(tx, {
      applicationId: app.id,
      familyId: app.familyId,
      childName: appRow.childName,
      reference: app.reference,
      fromStage,
      toStage: targetStage,
      actor: params.actor,
      reason: params.note?.trim()
        ? `Reopened: ${params.note.trim()}`
        : `Reopened from ${formatStageLabel(fromStage)}`,
      now,
    });

    return {
      applicationId: app.id,
      familyId: app.familyId,
      fromStage,
      toStage: targetStage,
      waitlistPosition: null,
      waitlistPrompt: null,
      capacity: null,
    };
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "application.reopened",
    entityType: "application",
    entityId: out.applicationId,
    beforeJson: { stage: out.fromStage },
    afterJson: { stage: out.toStage },
  });

  return out;
}

export async function updateGradeCapacity(params: {
  intakeId: string;
  gradeId: string;
  places: number;
  actor: SessionUser;
}): Promise<{ capacity: CapacitySummary; warning: string | null }> {
  if (
    !hasCapability(params.actor.role, "settings.pipeline_templates_sla") &&
    !hasCapability(params.actor.role, "settings.users_and_system")
  ) {
    throw new ForbiddenError("Only Super Admin or Head of Admissions can update grade capacity.");
  }

  if (!Number.isInteger(params.places) || params.places < 0 || params.places > 500) {
    throw new StageRuleError("Places must be a whole number between 0 and 500.");
  }

  await processOfferMaintenance();

  const { capacity, prevPlaces } = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(capacities)
      .where(
        and(eq(capacities.intakeId, params.intakeId), eq(capacities.gradeId, params.gradeId))
      )
      .limit(1);

    const prevPlaces = existing?.places ?? 0;

    if (existing) {
      await tx
        .update(capacities)
        .set({ places: params.places, updatedAt: new Date() })
        .where(eq(capacities.id, existing.id));
    } else {
      await tx.insert(capacities).values({
        intakeId: params.intakeId,
        gradeId: params.gradeId,
        places: params.places,
        reserved: 0,
        enrolled: 0,
      });
    }

    const synced = await syncCapacityForGradeIntake(tx, params.intakeId, params.gradeId);
    return { capacity: synced, prevPlaces };
  });

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "capacity.updated",
    entityType: "capacity",
    entityId: `${params.intakeId}:${params.gradeId}`,
    beforeJson: { places: prevPlaces },
    afterJson: {
      places: capacity.places,
      reserved: capacity.reserved,
      enrolled: capacity.enrolled,
      overCapacity: capacity.overCapacity,
    },
  });

  const committed = capacity.reserved + capacity.enrolled;
  const warning = capacity.overCapacity
    ? `Places set to ${capacity.places}, which is below the ${committed} already reserved or enrolled. Nobody was removed, and new offers are blocked until places open up.`
    : null;

  return { capacity, warning };
}

export async function updateDocumentTypeRule(params: {
  documentTypeId: string;
  requiredBeforeStage: ApplicationStage | null;
  exemptSectionSlugs: string[];
  actor: SessionUser;
}) {
  if (
    !hasCapability(params.actor.role, "settings.pipeline_templates_sla") &&
    !hasCapability(params.actor.role, "settings.users_and_system")
  ) {
    throw new ForbiddenError("Only Super Admin or Head of Admissions can edit document rules.");
  }

  const [existing] = await db
    .select()
    .from(documentTypes)
    .where(eq(documentTypes.id, params.documentTypeId))
    .limit(1);

  if (!existing) throw new NotFoundError("Document type not found.");

  const validSlugs = ["pre-school", "primary", "junior", "senior", "cambridge"];
  const cleanedExempt = Array.from(
    new Set(params.exemptSectionSlugs.filter((s) => validSlugs.includes(s)))
  );

  const [updated] = await db
    .update(documentTypes)
    .set({
      requiredBeforeStage: params.requiredBeforeStage,
      exemptSectionSlugs: cleanedExempt,
    })
    .where(eq(documentTypes.id, params.documentTypeId))
    .returning();

  await logAudit({
    userId: params.actor.id,
    userEmail: params.actor.email,
    userRole: params.actor.role,
    action: "document_type.rule_updated",
    entityType: "document_type",
    entityId: updated.id,
    beforeJson: {
      requiredBeforeStage: existing.requiredBeforeStage,
      exemptSectionSlugs: existing.exemptSectionSlugs,
    },
    afterJson: {
      requiredBeforeStage: updated.requiredBeforeStage,
      exemptSectionSlugs: updated.exemptSectionSlugs,
    },
  });

  return updated;
}

async function recordStageAuditAndTimeline(
  tx: DbOrTx,
  params: {
    applicationId: string;
    familyId: string;
    childName: string;
    reference: string;
    fromStage: ApplicationStage;
    toStage: ApplicationStage;
    actor: SessionUser;
    reason: string | null;
    now: Date;
  }
) {
  await tx.insert(stageChanges).values({
    applicationId: params.applicationId,
    fromStage: params.fromStage,
    toStage: params.toStage,
    changedBy: params.actor.id,
    reason: params.reason,
    createdAt: params.now,
  });

  await tx.insert(activities).values({
    familyId: params.familyId,
    applicationId: params.applicationId,
    type: "stage_change",
    direction: "internal",
    summary: `${params.childName} moved from ${formatStageLabel(params.fromStage)} to ${formatStageLabel(params.toStage)}`,
    body: params.reason ?? null,
    createdBy: params.actor.id,
    createdAt: params.now,
    metadata: {
      fromStage: params.fromStage,
      toStage: params.toStage,
      reference: params.reference,
    },
  });
}
