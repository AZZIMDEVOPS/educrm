import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activities,
  applications,
  channelSlaTargets,
  children,
  emailAddressBlocks,
  emailOptOuts,
  families,
  grades,
  guardians,
  inAppAlerts,
  inboundEmails,
  tasks,
  users,
  visits,
} from "@/db/schema";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { ForbiddenError, listFamilies, NotFoundError } from "./family-service";
import { getEmailsToSortCounts } from "./inbound-email-service";
import { listApprovalQueue } from "./message-service";
import { getOverdueFollowUpCounts } from "./overdue-service";
import { InvalidFilterError } from "./pipeline-service";
import { processOfferMaintenance } from "./stage-service";
import {
  computeChannelResponseDue,
  formatWorkingClockLabel,
  getNairobiParts,
  loadWorkingCalendarFromDb,
  nairobiDateAtMins,
  workingMinutesBetween,
} from "./working-time";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const OPEN_STAGES = [
  "new",
  "contacted",
  "qualified",
  "application_started",
  "application_complete",
  "interview_or_assessment",
  "offer_issued",
  "accepted",
] as const;

export interface MyDayAnswerItem {
  applicationId: string;
  reference: string;
  familyId: string;
  guardianName: string;
  guardianPhone: string | null;
  guardianEmail: string | null;
  emailStopped: boolean;
  emailBlockedReason: string | null;
  inboundEmailId: string | null;
  hasInboundEmail: boolean;
  childName: string;
  gradeName: string | null;
  firstChannel: string;
  firstSourceLabel: string;
  ownerId: string | null;
  ownerName: string;
  firstResponseDueAt: string;
  remainingWorkingMins: number;
  clockLabel: string;
  clockTone: "overdue" | "due_soon" | "on_track";
  reopenedForBounce: boolean;
  parentQuestion: string | null;
}

export interface MyDayFollowUpItem {
  id: string;
  kind: "task" | "stalled";
  taskId: string | null;
  taskType: string;
  applicationId: string;
  reference: string;
  familyId: string;
  guardianName: string;
  guardianPhone: string | null;
  guardianEmail: string | null;
  emailStopped: boolean;
  emailBlockedReason: string | null;
  childName: string;
  gradeName: string | null;
  ownerId: string | null;
  ownerName: string;
  title: string;
  dueAt: string;
  isOverdue: boolean;
  isDueSoon: boolean;
  isStalled: boolean;
  stalledDays: number | null;
  remindedAt: string | null;
  inboundReply: {
    inboundEmailId: string;
    subject: string;
    preview: string;
    fromEmail: string;
    senderNotOnRecord: boolean;
  } | null;
}

export interface MyDayVisitItem {
  visitId: string;
  applicationId: string;
  familyId: string;
  type: string;
  startsAt: string;
  endsAt: string;
  guardianName: string;
  childName: string;
  hostName: string;
  canMarkArrived: boolean;
}

export interface MyDayAlertItem {
  id: string;
  kind: string;
  message: string;
  familyId: string | null;
  applicationId: string | null;
  createdAt: string;
}

export interface MyDayUnassignedItem {
  applicationId: string;
  reference: string;
  familyId: string;
  guardianName: string;
  guardianPhone: string | null;
  childName: string;
  gradeName: string | null;
  stage: string;
  firstSourceLabel: string;
  createdAt: string;
}

export interface MyDaySearchHit {
  familyId: string;
  displayName: string;
  guardianName: string;
  guardianPhone: string | null;
  estate: string | null;
  ownerName: string;
  childrenSummary: string;
}

export interface MyDayData {
  viewerRole: string;
  viewerName: string;
  viewerSections: string[];
  canFilterTeam: boolean;
  selectedOwnerId: string; // "all" | "unassigned" | uuid
  counts: {
    waitingFirstReply: number;
    overdueFollowUps: number;
    dueTodayFollowUps: number;
    visitsToday: number;
    messagesToRelease: number;
    emailsToSort?: number;
    emailsNeedsMatching?: number;
    emailsFiltered?: number;
    emailsFailed?: number;
  };
  answerFirst: MyDayAnswerItem[];
  followUps: MyDayFollowUpItem[];
  visitsToday: MyDayVisitItem[];
  messagesToRelease: Awaited<ReturnType<typeof listApprovalQueue>>;
  unassignedEnquiries: MyDayUnassignedItem[];
  alerts: MyDayAlertItem[];
  totalAlertsCount: number;
  searchResults: MyDaySearchHit[] | null;
  nextUpcomingFollowUp: {
    dueAt: string;
    title: string;
    childName: string;
  } | null;
  owners: Array<{ id: string; name: string; role: string }>;
}

export async function getMyDayData(
  actor: SessionUser,
  params: { ownerId?: string; q?: string } = {}
): Promise<MyDayData> {
  if (!hasCapability(actor.role, "my_day.view")) {
    throw new ForbiddenError("You do not have permission to view My day.");
  }

  const canFilterTeam =
    actor.role === "super_admin" || actor.role === "head_of_admissions";

  let effectiveOwnerId: string | null = null;
  let filterUnassignedOnly = false;
  let selectedOwnerId = "all";

  if (!canFilterTeam) {
    // Admissions Officers strictly see their own work only
    effectiveOwnerId = actor.id;
    selectedOwnerId = actor.id;
  } else if (params.ownerId === "unassigned") {
    filterUnassignedOnly = true;
    selectedOwnerId = "unassigned";
  } else if (params.ownerId && params.ownerId !== "all") {
    if (!UUID_REGEX.test(params.ownerId)) {
      throw new InvalidFilterError("Invalid owner filter.");
    }
    effectiveOwnerId = params.ownerId;
    selectedOwnerId = params.ownerId;
  }

  await processOfferMaintenance();

  const now = new Date();
  const cal = await loadWorkingCalendarFromDb();
  const { ymd: todayYmd } = getNairobiParts(now);
  const todayStart = nairobiDateAtMins(todayYmd, 0);
  const todayEnd = nairobiDateAtMins(todayYmd, 24 * 60 - 1);

  const [slaRows, ownerRows] = await Promise.all([
    db.select().from(channelSlaTargets),
    canFilterTeam
      ? db
          .select({ id: users.id, name: users.name, role: users.role })
          .from(users)
          .where(
            and(
              eq(users.status, "active"),
              inArray(users.role, ["super_admin", "head_of_admissions", "admissions_officer"])
            )
          )
          .orderBy(asc(users.name))
      : Promise.resolve([]),
  ]);
  const slaByChannel = new Map(slaRows.map((s) => [s.channel, s]));

  // 1. Answer these first (unanswered open enquiries with measured/backfilled clock)
  const answerConds = [
    eq(families.status, "active"),
    inArray(applications.stage, [...OPEN_STAGES]),
    isNull(applications.firstRespondedAt),
    ne(applications.firstResponseStatus, "not_measured"),
  ];
  if (filterUnassignedOnly) {
    answerConds.push(isNull(applications.ownerId));
  } else if (effectiveOwnerId) {
    answerConds.push(eq(applications.ownerId, effectiveOwnerId));
  }

  const answerRows = await db
    .select({
      applicationId: applications.id,
      reference: applications.reference,
      familyId: applications.familyId,
      familyPrimaryGuardianId: families.primaryGuardianId,
      familyDisplayName: families.displayName,
      familyEstate: families.estate,
      childName: children.name,
      gradeName: grades.name,
      firstChannel: applications.firstChannel,
      firstSourceLabel: applications.firstSourceLabel,
      ownerId: applications.ownerId,
      ownerName: users.name,
      createdAt: applications.createdAt,
      firstResponseDueAt: applications.firstResponseDueAt,
      firstResponseReopenedReason: applications.firstResponseReopenedReason,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .leftJoin(users, eq(users.id, applications.ownerId))
    .where(and(...answerConds));

  // Fetch parent's enquiry question/message for each Answer-first application (Item 8)
  const answerAppIds = answerRows.map((r) => r.applicationId);
  const questionByApp = new Map<string, string>();
  if (answerAppIds.length > 0) {
    const inboundActs = await db
      .select({
        applicationId: activities.applicationId,
        body: activities.body,
      })
      .from(activities)
      .where(
        and(
          inArray(activities.applicationId, answerAppIds),
          eq(activities.direction, "inbound")
        )
      )
      .orderBy(asc(activities.createdAt));
    for (const a of inboundActs) {
      if (a.applicationId && a.body?.trim() && !questionByApp.has(a.applicationId)) {
        questionByApp.set(a.applicationId, a.body.trim());
      }
    }
  }

  // 2. Open tasks (overdue + due today + next upcoming after today)
  const taskConds = [
    eq(tasks.status, "open"),
    eq(families.status, "active"),
    ne(applications.stage, "closed_duplicate"),
  ];
  if (filterUnassignedOnly) {
    taskConds.push(isNull(applications.ownerId));
  } else if (effectiveOwnerId) {
    taskConds.push(eq(tasks.ownerId, effectiveOwnerId));
  }

  const allOpenTasks = await db
    .select({
      id: tasks.id,
      type: tasks.type,
      title: tasks.title,
      dueAt: tasks.dueAt,
      remindedAt: tasks.remindedAt,
      ownerId: tasks.ownerId,
      ownerName: users.name,
      applicationId: tasks.applicationId,
      reference: applications.reference,
      familyId: tasks.familyId,
      familyPrimaryGuardianId: families.primaryGuardianId,
      familyDisplayName: families.displayName,
      familyEstate: families.estate,
      childName: children.name,
      gradeName: grades.name,
    })
    .from(tasks)
    .innerJoin(applications, eq(applications.id, tasks.applicationId))
    .innerJoin(families, eq(families.id, tasks.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .leftJoin(users, eq(users.id, tasks.ownerId))
    .where(and(...taskConds))
    .orderBy(asc(tasks.dueAt));

  // 3. Stalled open applications
  const stalledConds = [
    eq(families.status, "active"),
    inArray(applications.stage, [...OPEN_STAGES]),
  ];
  if (filterUnassignedOnly) {
    stalledConds.push(isNull(applications.ownerId));
  } else if (effectiveOwnerId) {
    stalledConds.push(eq(applications.ownerId, effectiveOwnerId));
  }
  const stalledRows = await db
    .select({
      applicationId: applications.id,
      reference: applications.reference,
      familyId: applications.familyId,
      familyPrimaryGuardianId: families.primaryGuardianId,
      familyDisplayName: families.displayName,
      familyEstate: families.estate,
      childName: children.name,
      gradeName: grades.name,
      ownerId: applications.ownerId,
      ownerName: users.name,
      lastActivityAt: applications.lastActivityAt,
      stalledFlaggedAt: applications.stalledFlaggedAt,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .leftJoin(users, eq(users.id, applications.ownerId))
    .where(and(...stalledConds))
    .orderBy(asc(applications.lastActivityAt));

  const activeStalledRows = stalledRows.filter((r) => r.stalledFlaggedAt !== null);

  // 4. Visits today (Nairobi calendar day)
  const visitConds = [
    inArray(visits.status, ["booked", "rescheduled"]),
    eq(families.status, "active"),
    gte(visits.startsAt, todayStart),
    lte(visits.startsAt, todayEnd),
  ];
  if (filterUnassignedOnly) {
    visitConds.push(isNull(applications.ownerId));
  } else if (effectiveOwnerId) {
    visitConds.push(
      or(eq(visits.hostId, effectiveOwnerId), eq(applications.ownerId, effectiveOwnerId))!
    );
  }

  const visitRows = await db
    .select({
      visitId: visits.id,
      applicationId: visits.applicationId,
      familyId: visits.familyId,
      familyPrimaryGuardianId: families.primaryGuardianId,
      familyDisplayName: families.displayName,
      familyEstate: families.estate,
      type: visits.type,
      startsAt: visits.startsAt,
      endsAt: visits.endsAt,
      childName: children.name,
      hostName: users.name,
    })
    .from(visits)
    .innerJoin(applications, eq(applications.id, visits.applicationId))
    .innerJoin(families, eq(families.id, visits.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(users, eq(users.id, visits.hostId))
    .where(and(...visitConds))
    .orderBy(asc(visits.startsAt));

  // 4b. Unassigned open enquiries for Head of Admissions / Super Admin (Item 13)
  const unassignedRows =
    canFilterTeam && (selectedOwnerId === "all" || filterUnassignedOnly)
      ? await db
          .select({
            applicationId: applications.id,
            reference: applications.reference,
            familyId: applications.familyId,
            familyPrimaryGuardianId: families.primaryGuardianId,
            familyDisplayName: families.displayName,
            childName: children.name,
            gradeName: grades.name,
            stage: applications.stage,
            firstSourceLabel: applications.firstSourceLabel,
            createdAt: applications.createdAt,
          })
          .from(applications)
          .innerJoin(families, eq(families.id, applications.familyId))
          .innerJoin(children, eq(children.id, applications.childId))
          .leftJoin(grades, eq(grades.id, applications.gradeId))
          .where(
            and(
              eq(families.status, "active"),
              inArray(applications.stage, [...OPEN_STAGES]),
              isNull(applications.ownerId)
            )
          )
          .orderBy(asc(applications.createdAt))
      : [];

  // Batch fetch primary guardians for all involved families
  const allFamilyIds = Array.from(
    new Set([
      ...answerRows.map((r) => r.familyId),
      ...allOpenTasks.map((r) => r.familyId),
      ...activeStalledRows.map((r) => r.familyId),
      ...visitRows.map((r) => r.familyId),
      ...unassignedRows.map((r) => r.familyId),
    ])
  );

  const guardianRows =
    allFamilyIds.length > 0
      ? await db
          .select({
            id: guardians.id,
            familyId: guardians.familyId,
            name: guardians.name,
            phonePrimary: guardians.phonePrimary,
            email: guardians.email,
            optedOutAll: guardians.optedOutAll,
            estate: guardians.estate,
          })
          .from(guardians)
          .where(
            and(
              inArray(guardians.familyId, allFamilyIds),
              isNull(guardians.mergedIntoGuardianId)
            )
          )
      : [];

  const primaryIds = new Set(
    [
      ...answerRows.map((r) => r.familyPrimaryGuardianId),
      ...allOpenTasks.map((r) => r.familyPrimaryGuardianId),
      ...activeStalledRows.map((r) => r.familyPrimaryGuardianId),
      ...visitRows.map((r) => r.familyPrimaryGuardianId),
      ...unassignedRows.map((r) => r.familyPrimaryGuardianId),
    ].filter(Boolean) as string[]
  );

  const guardianByFamily = new Map<
    string,
    { name: string; phone: string | null; email: string | null; optedOutAll: boolean; estate: string | null }
  >();
  for (const g of guardianRows) {
    const existing = guardianByFamily.get(g.familyId);
    if (!existing || primaryIds.has(g.id)) {
      guardianByFamily.set(g.familyId, {
        name: g.name,
        phone: g.phonePrimary,
        email: g.email,
        optedOutAll: g.optedOutAll,
        estate: g.estate,
      });
    }
  }

  const guardiansByFamilyList = new Map<string, typeof guardianRows>();
  for (const g of guardianRows) {
    const list = guardiansByFamilyList.get(g.familyId) ?? [];
    list.push(g);
    guardiansByFamilyList.set(g.familyId, list);
  }

  // Fix 2b & Fix 7: Check active bounce blocks and email-level stops for ALL guardians on involved families
  const involvedEmails = Array.from(
    new Set(
      guardianRows
        .map((g) => g.email?.trim().toLowerCase())
        .filter((e): e is string => Boolean(e))
    )
  );
  const activeBlockByEmail = new Map<string, string>();
  const activeOptOutEmailSet = new Set<string>();
  if (involvedEmails.length > 0) {
    const [blockRows, optOutRows] = await Promise.all([
      db
        .select({ emailNormalised: emailAddressBlocks.emailNormalised, smtpCode: emailAddressBlocks.smtpCode })
        .from(emailAddressBlocks)
        .where(
          and(
            inArray(emailAddressBlocks.emailNormalised, involvedEmails),
            isNull(emailAddressBlocks.clearedAt)
          )
        ),
      db
        .select({ emailNormalised: emailOptOuts.emailNormalised })
        .from(emailOptOuts)
        .where(inArray(emailOptOuts.emailNormalised, involvedEmails)),
    ]);
    for (const b of blockRows) {
      activeBlockByEmail.set(
        b.emailNormalised,
        `Email address blocked after bounce${b.smtpCode ? ` (${b.smtpCode})` : ""}`
      );
    }
    for (const o of optOutRows) activeOptOutEmailSet.add(o.emailNormalised);
  }

  // Batch fetch unanswered inbound email replies for follow-ups (Part 1 #2)
  const inboundReplyRows =
    allFamilyIds.length > 0
      ? await db
          .select({
            id: inboundEmails.id,
            familyId: inboundEmails.familyId,
            applicationId: inboundEmails.applicationId,
            subject: inboundEmails.subject,
            bodyText: inboundEmails.bodyText,
            fromEmail: inboundEmails.fromEmail,
            senderNotOnRecord: inboundEmails.senderNotOnRecord,
            receivedAt: inboundEmails.receivedAt,
          })
          .from(inboundEmails)
          .where(
            and(
              inArray(inboundEmails.familyId, allFamilyIds),
              eq(inboundEmails.needsReply, true),
              inArray(inboundEmails.status, ["threaded", "new_enquiry"])
            )
          )
          .orderBy(desc(inboundEmails.receivedAt))
      : [];

  const inboundReplyByApp = new Map<
    string,
    {
      inboundEmailId: string;
      subject: string;
      preview: string;
      fromEmail: string;
      senderNotOnRecord: boolean;
    }
  >();
  const inboundReplyByFamily = new Map<
    string,
    {
      inboundEmailId: string;
      subject: string;
      preview: string;
      fromEmail: string;
      senderNotOnRecord: boolean;
    }
  >();
  for (const ir of inboundReplyRows) {
    const previewLines = (ir.bodyText ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join(" ")
      .slice(0, 240);
    const entry = {
      inboundEmailId: ir.id,
      subject: ir.subject,
      preview: previewLines,
      fromEmail: ir.fromEmail,
      senderNotOnRecord: ir.senderNotOnRecord,
    };
    if (ir.applicationId && !inboundReplyByApp.has(ir.applicationId)) {
      inboundReplyByApp.set(ir.applicationId, entry);
    }
    if (ir.familyId && !inboundReplyByFamily.has(ir.familyId)) {
      inboundReplyByFamily.set(ir.familyId, entry);
    }
  }

  // Optional family search across ALL families the user may see (Item 5) — never changes today's counts!
  const qRaw = params.q?.trim() ?? "";
  let searchResults: MyDaySearchHit[] | null = null;
  if (qRaw) {
    const found = await listFamilies({ q: qRaw }, actor);
    searchResults = found.slice(0, 20).map((f) => ({
      familyId: f.id,
      displayName: f.displayName,
      guardianName: f.primaryGuardianName || f.displayName,
      guardianPhone: f.primaryPhone || null,
      estate: f.estate,
      ownerName: f.ownerName || "Unassigned",
      childrenSummary: f.children
        .map((c) => `${c.childName}${c.gradeName ? ` (${c.gradeName})` : ""}`)
        .join(", "),
    }));
  }

  // Build Answer these first list
  const answerFirst: MyDayAnswerItem[] = [];
  for (const r of answerRows) {
    const sla = slaByChannel.get(r.firstChannel);
    const targetMins = sla?.targetWorkingMinutes ?? 240;
    const warnPct = sla?.warningThresholdPercent ?? 75;
    const effectiveDueAt =
      r.firstResponseDueAt ??
      computeChannelResponseDue(r.createdAt, r.firstChannel, targetMins, cal);

    const inReply =
      inboundReplyByApp.get(r.applicationId) ??
      inboundReplyByFamily.get(r.familyId) ??
      null;

    // Fix 7: If a specific guardian (e.g. second guardian) wrote the email, show THAT guardian's name and number
    let g = guardianByFamily.get(r.familyId);
    if (inReply?.fromEmail) {
      const senderNorm = inReply.fromEmail.trim().toLowerCase();
      const matchedGuard = (guardiansByFamilyList.get(r.familyId) ?? []).find(
        (cand) => cand.email?.trim().toLowerCase() === senderNorm
      );
      if (matchedGuard) {
        g = {
          name: matchedGuard.name,
          phone: matchedGuard.phonePrimary,
          email: matchedGuard.email,
          optedOutAll: matchedGuard.optedOutAll,
          estate: matchedGuard.estate,
        };
      }
    }

    const effectiveTargetMins =
      targetMins <= 0
        ? Math.max(60, workingMinutesBetween(r.createdAt, effectiveDueAt, cal))
        : targetMins;
    const warnRemaining = Math.round(effectiveTargetMins * ((100 - warnPct) / 100));
    const remainingWorkingMins = workingMinutesBetween(now, effectiveDueAt, cal);

    const isPastDue =
      remainingWorkingMins < 0 ||
      (remainingWorkingMins === 0 && now.getTime() > effectiveDueAt.getTime());

    const clockTone: "overdue" | "due_soon" | "on_track" = isPastDue
      ? "overdue"
      : remainingWorkingMins <= warnRemaining
        ? "due_soon"
        : "on_track";

    answerFirst.push({
      applicationId: r.applicationId,
      reference: r.reference,
      familyId: r.familyId,
      guardianName: g?.name ?? r.familyDisplayName,
      guardianPhone: g?.phone ?? null,
      guardianEmail: g?.email ?? null,
      emailStopped: Boolean(
        g?.optedOutAll || (g?.email && activeOptOutEmailSet.has(g.email.trim().toLowerCase()))
      ),
      emailBlockedReason: g?.email
        ? activeBlockByEmail.get(g.email.trim().toLowerCase()) ?? null
        : null,
      inboundEmailId: inReply?.inboundEmailId ?? null,
      hasInboundEmail: Boolean(inReply) || r.firstChannel === "email",
      childName: r.childName,
      gradeName: r.gradeName,
      firstChannel: r.firstChannel,
      firstSourceLabel: r.firstSourceLabel,
      ownerId: r.ownerId,
      ownerName: r.ownerName ?? "Unassigned",
      firstResponseDueAt: effectiveDueAt.toISOString(),
      remainingWorkingMins,
      clockLabel: formatWorkingClockLabel(remainingWorkingMins, {
        now,
        cal,
        dueAt: effectiveDueAt,
      }),
      clockTone,
      reopenedForBounce: r.firstResponseReopenedReason === "bounced_email",
      parentQuestion: questionByApp.get(r.applicationId) ?? null,
    });
  }
  answerFirst.sort((a, b) => a.remainingWorkingMins - b.remainingWorkingMins);

  // Build Follow-ups list: stalled at top, then overdue tasks (oldest first), then due today (soonest first)
  const followUps: MyDayFollowUpItem[] = [];
  let overdueCount = 0;
  let dueTodayCount = 0;
  let nextUpcomingFollowUp: MyDayData["nextUpcomingFollowUp"] = null;

  for (const s of activeStalledRows) {
    const g = guardianByFamily.get(s.familyId);
    const daysUntouched = Math.max(
      1,
      Math.floor((now.getTime() - s.lastActivityAt.getTime()) / (24 * 60 * 60 * 1000))
    );
    followUps.push({
      id: `stalled:${s.applicationId}`,
      kind: "stalled",
      taskId: null,
      taskType: "call",
      applicationId: s.applicationId,
      reference: s.reference,
      familyId: s.familyId,
      guardianName: g?.name ?? s.familyDisplayName,
      guardianPhone: g?.phone ?? null,
      guardianEmail: g?.email ?? null,
      emailStopped: Boolean(
        g?.optedOutAll || (g?.email && activeOptOutEmailSet.has(g.email.trim().toLowerCase()))
      ),
      emailBlockedReason: g?.email
        ? activeBlockByEmail.get(g.email.trim().toLowerCase()) ?? null
        : null,
      childName: s.childName,
      gradeName: s.gradeName,
      ownerId: s.ownerId,
      ownerName: s.ownerName ?? "Unassigned",
      title: `Stalled — ${daysUntouched} ${daysUntouched === 1 ? "day" : "days"} without activity`,
      dueAt: s.lastActivityAt.toISOString(),
      isOverdue: true,
      isDueSoon: false,
      isStalled: true,
      stalledDays: daysUntouched,
      remindedAt: null,
      inboundReply: null,
    });
  }

  for (const t of allOpenTasks) {
    const g = guardianByFamily.get(t.familyId);
    const isOverdue = t.dueAt.getTime() < now.getTime();
    const isToday = t.dueAt.getTime() >= now.getTime() && t.dueAt.getTime() <= todayEnd.getTime();

    if (!isOverdue && !isToday) {
      if (!nextUpcomingFollowUp) {
        nextUpcomingFollowUp = {
          dueAt: t.dueAt.toISOString(),
          title: t.title,
          childName: t.childName,
        };
      }
      continue;
    }

    if (isOverdue) overdueCount += 1;
    else dueTodayCount += 1;

    const matchedReply =
      t.type === "email" ||
      /^reply to email/i.test(t.title) ||
      /closed application email/i.test(t.title)
        ? inboundReplyByApp.get(t.applicationId) ?? inboundReplyByFamily.get(t.familyId) ?? null
        : null;

    followUps.push({
      id: t.id,
      kind: "task",
      taskId: t.id,
      taskType: t.type,
      applicationId: t.applicationId,
      reference: t.reference,
      familyId: t.familyId,
      guardianName: g?.name ?? t.familyDisplayName,
      guardianPhone: g?.phone ?? null,
      guardianEmail: g?.email ?? null,
      emailStopped: Boolean(
        g?.optedOutAll || (g?.email && activeOptOutEmailSet.has(g.email.trim().toLowerCase()))
      ),
      emailBlockedReason: g?.email
        ? activeBlockByEmail.get(g.email.trim().toLowerCase()) ?? null
        : null,
      childName: t.childName,
      gradeName: t.gradeName,
      ownerId: t.ownerId,
      ownerName: t.ownerName ?? "Unassigned",
      title: t.title,
      dueAt: t.dueAt.toISOString(),
      isOverdue,
      isDueSoon:
        !isOverdue && t.dueAt.getTime() - now.getTime() <= 60 * 60 * 1000,
      isStalled: false,
      stalledDays: null,
      remindedAt: t.remindedAt?.toISOString() ?? null,
      inboundReply: matchedReply,
    });
  }

  // Sort Follow-ups: stalled first, then by due time ascending, with parent email replies ABOVE ordinary follow-ups due at the same time (Part 1 #2)
  followUps.sort((a, b) => {
    if (a.isStalled !== b.isStalled) return a.isStalled ? -1 : 1;
    const dueA = Math.floor(new Date(a.dueAt).getTime() / 60_000);
    const dueB = Math.floor(new Date(b.dueAt).getTime() / 60_000);
    if (dueA !== dueB) return dueA - dueB;
    const replyA = a.inboundReply ? 0 : 1;
    const replyB = b.inboundReply ? 0 : 1;
    if (replyA !== replyB) return replyA - replyB;
    return a.dueAt.localeCompare(b.dueAt);
  });

  // Build Visits today
  const visitsToday: MyDayVisitItem[] = [];
  for (const v of visitRows) {
    const g = guardianByFamily.get(v.familyId);
    visitsToday.push({
      visitId: v.visitId,
      applicationId: v.applicationId,
      familyId: v.familyId,
      type: v.type,
      startsAt: v.startsAt.toISOString(),
      endsAt: v.endsAt.toISOString(),
      guardianName: g?.name ?? v.familyDisplayName,
      childName: v.childName,
      hostName: v.hostName ?? "Staff",
      canMarkArrived: now.getTime() >= v.startsAt.getTime() - 30 * 60 * 1000,
    });
  }

  // Build Unassigned open enquiries (Item 13)
  const unassignedEnquiries: MyDayUnassignedItem[] = unassignedRows.map((u) => {
    const g = guardianByFamily.get(u.familyId);
    return {
      applicationId: u.applicationId,
      reference: u.reference,
      familyId: u.familyId,
      guardianName: g?.name ?? u.familyDisplayName,
      guardianPhone: g?.phone ?? null,
      childName: u.childName,
      gradeName: u.gradeName,
      stage: u.stage,
      firstSourceLabel: u.firstSourceLabel,
      createdAt: u.createdAt.toISOString(),
    };
  });

  // Load unacknowledged in-app alerts + true total count (Item 12)
  const alertWhere = and(
    isNull(inAppAlerts.acknowledgedAt),
    canFilterTeam
      ? or(
          eq(inAppAlerts.recipientRole, "head_of_admissions"),
          eq(inAppAlerts.recipientUserId, actor.id)
        )!
      : eq(inAppAlerts.recipientUserId, actor.id)
  );

  const [alertCountRow, alertRows, sharedOverdue] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(inAppAlerts)
      .where(alertWhere),
    db
      .select()
      .from(inAppAlerts)
      .where(alertWhere)
      .orderBy(desc(inAppAlerts.createdAt))
      .limit(200),
    getOverdueFollowUpCounts({
      ownerId: filterUnassignedOnly ? "unassigned" : effectiveOwnerId ?? "all",
      now,
    }),
  ]);
  const totalAlertsCount = Number(alertCountRow[0]?.count ?? alertRows.length);

  const [messagesToRelease, sortCounts] = await Promise.all([
    listApprovalQueue(actor, {
      ownerId: filterUnassignedOnly ? "unassigned" : effectiveOwnerId ?? "all",
    }),
    canFilterTeam
      ? getEmailsToSortCounts()
      : Promise.resolve({ needsMatching: 0, filtered: 0, failed: 0, totalActionable: 0 }),
  ]);

  return {
    viewerRole: actor.role,
    viewerName: actor.name,
    viewerSections: actor.sectionSlugs ?? [],
    canFilterTeam,
    selectedOwnerId,
    counts: {
      waitingFirstReply: answerFirst.length,
      overdueFollowUps: sharedOverdue.total,
      dueTodayFollowUps: dueTodayCount,
      visitsToday: visitsToday.length,
      messagesToRelease: messagesToRelease.length,
      emailsToSort: sortCounts.totalActionable,
      emailsNeedsMatching: sortCounts.needsMatching,
      emailsFiltered: sortCounts.filtered,
      emailsFailed: sortCounts.failed,
    },
    answerFirst,
    followUps,
    visitsToday,
    messagesToRelease,
    unassignedEnquiries,
    alerts: alertRows.map((a) => ({
      id: a.id,
      kind: a.kind,
      message: a.message,
      familyId: a.familyId,
      applicationId: a.applicationId,
      createdAt: a.createdAt.toISOString(),
    })),
    totalAlertsCount,
    searchResults,
    nextUpcomingFollowUp,
    owners: ownerRows,
  };
}

export async function acknowledgeInAppAlert(alertId: string, actor: SessionUser) {
  if (!hasCapability(actor.role, "my_day.view")) {
    throw new ForbiddenError("You do not have permission to acknowledge alerts.");
  }

  const [existing] = await db
    .select()
    .from(inAppAlerts)
    .where(eq(inAppAlerts.id, alertId))
    .limit(1);

  if (!existing) throw new NotFoundError("Alert not found.");

  const isTeamLead =
    actor.role === "super_admin" || actor.role === "head_of_admissions";
  if (!isTeamLead && existing.recipientUserId !== actor.id) {
    throw new ForbiddenError("You can only acknowledge your own alerts.");
  }

  await db
    .update(inAppAlerts)
    .set({ acknowledgedAt: new Date(), acknowledgedBy: actor.id })
    .where(eq(inAppAlerts.id, alertId));
}
