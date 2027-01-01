import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import {
  applications,
  capacities,
  children,
  families,
  grades,
  guardians,
  intakes,
  lostReasons,
  sections,
  tasks,
  users,
} from "@/db/schema";
import { normaliseKenyanPhone } from "@/lib/format";
import { markTimeConsciousDefault, pickCurrentDefaultIntake } from "@/lib/current-intake";
import { hasCapability } from "@/server/auth/rbac";
import type { SessionUser } from "@/server/auth/session";
import { ForbiddenError } from "./family-service";
import { processOfferMaintenance } from "./stage-service";
import { flagLabels } from "@/lib/family-flags";
import {
  type ApplicationStage,
  type MainPipelineStage,
  MAIN_STAGE_KEYS,
} from "@/lib/pipeline-stages";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InvalidFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidFilterError";
  }
}

export interface PipelineFilters {
  section?: string; // slug e.g. "pre-school"
  intakeId?: string; // uuid | "all" | "not_chosen"
  gradeId?: string; // uuid | "all"
  ownerId?: string; // uuid | "all" | "unassigned"
  channel?: string;
  tag?: string;
  q?: string;
}

export interface PipelineCard {
  applicationId: string;
  reference: string;
  familyId: string;
  familyDisplayName: string;
  childId: string;
  childName: string;
  sectionId: string | null;
  sectionSlug: string | null;
  sectionName: string | null;
  gradeId: string | null;
  gradeName: string | null;
  gradeNotSure: boolean;
  intakeId: string | null;
  intakeName: string | null;
  intakeNotSure: boolean;
  stage: ApplicationStage;
  firstChannel: string;
  firstSourceLabel: string;
  primaryGuardianName: string | null;
  primaryGuardianPhone: string | null;
  estate: string | null;
  ownerId: string | null;
  ownerName: string | null;
  ownerInitials: string;
  tags: string[];
  isPartFinished: boolean;
  offerIssuedAt: string | null;
  offerExpiresAt: string | null;
  offerLapsedAt: string | null;
  acceptedAt: string | null;
  acceptanceMethod: string | null;
  acceptanceFeePaid: boolean;
  admissionNumber: string | null;
  waitlistPosition: number | null;
  waitlistedAt: string | null;
  lostReasonId: string | null;
  lostReasonLabel: string | null;
  lostReasonNote: string | null;
  closedAt: string | null;
  nextTask: {
    id: string;
    type: string;
    title: string;
    dueAt: string;
    isOverdue: boolean;
    isDueSoon: boolean;
  } | null;
  canMove: boolean;
  canMoveBackward: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineData {
  selectedIntakeId: string | null;
  selectedIntakeFilter: string; // uuid | "all" | "not_chosen"
  selectedIntakeName: string;
  noIntakeCount: number;
  openCount: number;
  stageCounts: Record<MainPipelineStage, number>;
  columns: Record<MainPipelineStage, PipelineCard[]>;
  waitlisted: PipelineCard[];
  lost: PipelineCard[];
  allMainCards: PipelineCard[];
  filterOptions: {
    sections: Array<{ id: string; slug: string; name: string }>;
    intakes: Array<{ id: string; name: string; isDefault: boolean }>;
    grades: Array<{ id: string; name: string; sectionId: string; sectionSlug: string }>;
    owners: Array<{ id: string; name: string; role: string }>;
    lostReasons: Array<{ id: string; slug: string; label: string; requiresNote: boolean }>;
    tags: string[];
  };
  capacitiesByGrade: Record<
    string,
    { places: number; reserved: number; enrolled: number; available: number; overCapacity: boolean }
  >;
}

function getInitials(name: string | null): string {
  if (!name) return "—";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export async function getPipelineData(
  actor: SessionUser,
  filters: PipelineFilters = {}
): Promise<PipelineData> {
  if (!hasCapability(actor.role, "pipeline.view")) {
    throw new ForbiddenError("You do not have permission to view the pipeline.");
  }

  // Validate UUID filters cleanly so invalid URLs never throw raw Postgres 22P02 errors (item 13)
  if (
    filters.ownerId &&
    filters.ownerId !== "all" &&
    filters.ownerId !== "unassigned" &&
    !UUID_REGEX.test(filters.ownerId)
  ) {
    throw new InvalidFilterError("Invalid owner filter in the page address.");
  }
  if (
    filters.gradeId &&
    filters.gradeId !== "all" &&
    !UUID_REGEX.test(filters.gradeId)
  ) {
    throw new InvalidFilterError("Invalid grade filter in the page address.");
  }
  if (
    filters.intakeId &&
    filters.intakeId !== "all" &&
    filters.intakeId !== "not_chosen" &&
    !UUID_REGEX.test(filters.intakeId)
  ) {
    throw new InvalidFilterError("Invalid intake filter in the page address.");
  }

  // Auto-lapse expired offers & send 2-working-day reminders
  await processOfferMaintenance();

  const now = new Date();
  const soonThresholdMs = 24 * 60 * 60 * 1000;

  const [sectionRows, intakeRows, gradeRows, ownerRows, lostReasonRows] = await Promise.all([
    db.select().from(sections).where(eq(sections.isActive, true)).orderBy(asc(sections.sortOrder)),
    db.select().from(intakes).where(eq(intakes.isActive, true)).orderBy(asc(intakes.year), asc(intakes.term)),
    db
      .select({
        id: grades.id,
        name: grades.name,
        sectionId: grades.sectionId,
        sectionSlug: sections.slug,
        sortOrder: grades.sortOrder,
      })
      .from(grades)
      .innerJoin(sections, eq(sections.id, grades.sectionId))
      .where(eq(grades.isActive, true))
      .orderBy(asc(sections.sortOrder), asc(grades.sortOrder)),
    db
      .select({ id: users.id, name: users.name, role: users.role })
      .from(users)
      .where(
        and(
          eq(users.status, "active"),
          inArray(users.role, ["super_admin", "head_of_admissions", "admissions_officer"])
        )
      )
      .orderBy(asc(users.name)),
    db
      .select()
      .from(lostReasons)
      .where(eq(lostReasons.isActive, true))
      .orderBy(asc(lostReasons.sortOrder)),
  ]);

  const timedIntakes = markTimeConsciousDefault(intakeRows, now);
  const defaultIntake = pickCurrentDefaultIntake(timedIntakes, now) ?? null;
  const selectedIntakeFilter =
    filters.intakeId === "all"
      ? "all"
      : filters.intakeId === "not_chosen"
        ? "not_chosen"
        : filters.intakeId
          ? filters.intakeId
          : defaultIntake?.id ?? "all";

  const selectedIntakeId =
    selectedIntakeFilter !== "all" && selectedIntakeFilter !== "not_chosen"
      ? selectedIntakeFilter
      : null;

  const selectedIntake = selectedIntakeId
    ? intakeRows.find((i) => i.id === selectedIntakeId) ?? null
    : null;
  const selectedIntakeName =
    selectedIntakeFilter === "not_chosen"
      ? "No intake chosen"
      : selectedIntake?.name ?? "All intakes";

  // Count all active non-duplicate enquiries with no intake chosen (matches Dashboard exactly)
  const noIntakeConds = [
    ne(applications.stage, "closed_duplicate"),
    eq(families.status, "active"),
    isNull(applications.intakeId),
  ];
  if (actor.role === "admissions_officer") {
    noIntakeConds.push(
      or(eq(applications.ownerId, actor.id), isNull(applications.ownerId))!
    );
  }
  const noIntakeRows = await db
    .select({ id: applications.id })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .where(and(...noIntakeConds));
  const noIntakeCount = noIntakeRows.length;

  // Build base conditions: exclude closed_duplicate & merged families
  const conditions = [
    ne(applications.stage, "closed_duplicate"),
    eq(families.status, "active"),
  ];

  if (actor.role === "admissions_officer") {
    conditions.push(
      or(eq(applications.ownerId, actor.id), isNull(applications.ownerId))!
    );
  }

  if (selectedIntakeFilter === "not_chosen") {
    conditions.push(
      or(isNull(applications.intakeId), eq(applications.intakeNotSure, true))!
    );
  } else if (selectedIntakeId) {
    conditions.push(eq(applications.intakeId, selectedIntakeId));
  }

  if (filters.section && filters.section !== "all") {
    const sec = sectionRows.find((s) => s.slug === filters.section);
    if (sec) conditions.push(eq(applications.sectionId, sec.id));
  }
  if (filters.gradeId && filters.gradeId !== "all") {
    conditions.push(eq(applications.gradeId, filters.gradeId));
  }
  if (filters.ownerId && filters.ownerId !== "all") {
    if (filters.ownerId === "unassigned") {
      conditions.push(isNull(applications.ownerId));
    } else {
      conditions.push(eq(applications.ownerId, filters.ownerId));
    }
  }
  if (filters.channel && filters.channel !== "all") {
    conditions.push(
      eq(
        applications.firstChannel,
        filters.channel as typeof applications.$inferSelect.firstChannel
      )
    );
  }

  const rows = await db
    .select({
      app: applications,
      familyDisplayName: families.displayName,
      familyPrimaryGuardianId: families.primaryGuardianId,
      familyEstate: families.estate,
      familyTags: families.tags,
      familyFlags: families.flags,
      familyOwnerId: families.ownerId,
      childName: children.name,
      sectionSlug: sections.slug,
      sectionName: sections.name,
      gradeName: grades.name,
      intakeName: intakes.name,
      ownerName: users.name,
      lostReasonLabel: lostReasons.label,
    })
    .from(applications)
    .innerJoin(families, eq(families.id, applications.familyId))
    .innerJoin(children, eq(children.id, applications.childId))
    .leftJoin(sections, eq(sections.id, applications.sectionId))
    .leftJoin(grades, eq(grades.id, applications.gradeId))
    .leftJoin(intakes, eq(intakes.id, applications.intakeId))
    .leftJoin(users, eq(users.id, applications.ownerId))
    .leftJoin(lostReasons, eq(lostReasons.id, applications.lostReasonId))
    .where(and(...conditions));

  const familyIds = Array.from(new Set(rows.map((r) => r.app.familyId)));
  const appIds = rows.map((r) => r.app.id);

  const [guardianRows, openTaskRows] = await Promise.all([
    familyIds.length > 0
      ? db
          .select({
            id: guardians.id,
            familyId: guardians.familyId,
            name: guardians.name,
            phonePrimary: guardians.phonePrimary,
            phoneSecondary: guardians.phoneSecondary,
            estate: guardians.estate,
          })
          .from(guardians)
          .where(
            and(
              inArray(guardians.familyId, familyIds),
              isNull(guardians.mergedIntoGuardianId)
            )
          )
      : Promise.resolve([]),
    appIds.length > 0
      ? db
          .select({
            id: tasks.id,
            applicationId: tasks.applicationId,
            type: tasks.type,
            title: tasks.title,
            dueAt: tasks.dueAt,
          })
          .from(tasks)
          .where(and(inArray(tasks.applicationId, appIds), eq(tasks.status, "open")))
          .orderBy(asc(tasks.dueAt))
      : Promise.resolve([]),
  ]);

  const guardianByFamily = new Map<
    string,
    { name: string; phonePrimary: string | null; estate: string | null; allPhones: string[] }
  >();
  const primaryGuardianIds = new Set(
    rows.map((r) => r.familyPrimaryGuardianId).filter(Boolean) as string[]
  );
  for (const g of guardianRows) {
    const existing = guardianByFamily.get(g.familyId);
    const phones = [g.phonePrimary, g.phoneSecondary].filter(Boolean) as string[];
    if (!existing) {
      guardianByFamily.set(g.familyId, {
        name: g.name,
        phonePrimary: g.phonePrimary,
        estate: g.estate,
        allPhones: phones,
      });
    } else {
      const mergedPhones = Array.from(new Set([...existing.allPhones, ...phones]));
      if (primaryGuardianIds.has(g.id)) {
        guardianByFamily.set(g.familyId, {
          name: g.name,
          phonePrimary: g.phonePrimary,
          estate: g.estate,
          allPhones: mergedPhones,
        });
      } else {
        existing.allPhones = mergedPhones;
      }
    }
  }

  const nextTaskByApp = new Map<
    string,
    { id: string; type: string; title: string; dueAt: Date }
  >();
  for (const t of openTaskRows) {
    if (!nextTaskByApp.has(t.applicationId)) {
      nextTaskByApp.set(t.applicationId, {
        id: t.id,
        type: t.type,
        title: t.title,
        dueAt: t.dueAt,
      });
    }
  }

  const allTagsSet = new Set<string>();
  const qRaw = filters.q?.trim() ?? "";
  const qLower = qRaw.toLowerCase();
  const qNormalisedPhone = qRaw ? normaliseKenyanPhone(qRaw) : null;
  const qDigits = qRaw.replace(/\D/g, "");
  const tagFilter = filters.tag?.trim().toLowerCase() ?? "";

  const canMoveBackwardRole =
    actor.role === "super_admin" || actor.role === "head_of_admissions";

  const cards: PipelineCard[] = [];

  for (const r of rows) {
    const g = guardianByFamily.get(r.app.familyId);
    const tags = [...flagLabels(r.familyFlags), ...(r.familyTags ?? [])];
    for (const t of tags) allTagsSet.add(t);

    if (tagFilter && tagFilter !== "all") {
      if (!tags.some((t) => t.toLowerCase() === tagFilter)) continue;
    }

    if (qLower) {
      const haystack = [
        r.childName,
        r.familyDisplayName,
        r.app.reference,
        g?.name ?? "",
        ...(g?.allPhones ?? []),
        r.familyEstate ?? g?.estate ?? "",
        r.gradeName ?? "",
        r.intakeName ?? "",
        r.app.admissionNumber ?? "",
      ]
        .join(" ")
        .toLowerCase();

      const phoneMatched =
        (qNormalisedPhone && (g?.allPhones ?? []).includes(qNormalisedPhone)) ||
        (qDigits.length >= 6 &&
          (g?.allPhones ?? []).some((p) => {
            const pDigits = p.replace(/\D/g, "");
            return (
              pDigits.includes(qDigits) ||
              (qDigits.startsWith("0") && pDigits.endsWith(qDigits.slice(1)))
            );
          }));

      if (!haystack.includes(qLower) && !phoneMatched) continue;
    }

    const nextTaskRaw = nextTaskByApp.get(r.app.id) ?? null;
    const nextTask = nextTaskRaw
      ? {
          id: nextTaskRaw.id,
          type: nextTaskRaw.type,
          title: nextTaskRaw.title,
          dueAt: nextTaskRaw.dueAt.toISOString(),
          isOverdue: nextTaskRaw.dueAt.getTime() < now.getTime(),
          isDueSoon:
            nextTaskRaw.dueAt.getTime() >= now.getTime() &&
            nextTaskRaw.dueAt.getTime() - now.getTime() <= soonThresholdMs,
        }
      : null;

    const effectiveOwnerId = r.app.ownerId ?? r.familyOwnerId;
    const canMove =
      actor.role === "super_admin" ||
      actor.role === "head_of_admissions" ||
      (actor.role === "admissions_officer" &&
        Boolean(effectiveOwnerId) &&
        effectiveOwnerId === actor.id);

    cards.push({
      applicationId: r.app.id,
      reference: r.app.reference,
      familyId: r.app.familyId,
      familyDisplayName: r.familyDisplayName,
      childId: r.app.childId,
      childName: r.childName,
      sectionId: r.app.sectionId,
      sectionSlug: r.sectionSlug,
      sectionName: r.sectionName,
      gradeId: r.app.gradeId,
      gradeName: r.gradeName,
      gradeNotSure: r.app.gradeNotSure,
      intakeId: r.app.intakeId,
      intakeName: r.intakeName,
      intakeNotSure: r.app.intakeNotSure,
      stage: r.app.stage,
      firstChannel: r.app.firstChannel,
      firstSourceLabel: r.app.firstSourceLabel,
      primaryGuardianName: g?.name ?? null,
      primaryGuardianPhone: g?.phonePrimary ?? null,
      estate: r.familyEstate ?? g?.estate ?? null,
      ownerId: r.app.ownerId,
      ownerName: r.ownerName ?? null,
      ownerInitials: getInitials(r.ownerName ?? null),
      tags,
      isPartFinished: r.app.isPartFinished,
      offerIssuedAt: r.app.offerIssuedAt?.toISOString() ?? null,
      offerExpiresAt: r.app.offerExpiresAt?.toISOString() ?? null,
      offerLapsedAt: r.app.offerLapsedAt?.toISOString() ?? null,
      acceptedAt: r.app.acceptedAt?.toISOString() ?? null,
      acceptanceMethod: r.app.acceptanceMethod ?? null,
      acceptanceFeePaid: r.app.acceptanceFeePaid,
      admissionNumber: r.app.admissionNumber ?? null,
      waitlistPosition: r.app.waitlistPosition ?? null,
      waitlistedAt: r.app.waitlistedAt?.toISOString() ?? null,
      lostReasonId: r.app.lostReasonId ?? null,
      lostReasonLabel: r.lostReasonLabel ?? null,
      lostReasonNote: r.app.lostReasonNote ?? null,
      closedAt: r.app.closedAt?.toISOString() ?? null,
      nextTask,
      canMove,
      canMoveBackward: canMove && canMoveBackwardRole,
      createdAt: r.app.createdAt.toISOString(),
      updatedAt: r.app.updatedAt.toISOString(),
    });
  }

  const sortCards = (a: PipelineCard, b: PipelineCard) => {
    const aLapsed = a.stage === "offer_issued" && a.offerLapsedAt ? 1 : 0;
    const bLapsed = b.stage === "offer_issued" && b.offerLapsedAt ? 1 : 0;
    if (aLapsed !== bLapsed) return bLapsed - aLapsed;

    const aOverdue = a.nextTask?.isOverdue ? 1 : 0;
    const bOverdue = b.nextTask?.isOverdue ? 1 : 0;
    if (aOverdue !== bOverdue) return bOverdue - aOverdue;

    const aDue = a.nextTask ? new Date(a.nextTask.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
    const bDue = b.nextTask ? new Date(b.nextTask.dueAt).getTime() : Number.MAX_SAFE_INTEGER;
    if (aDue !== bDue) return aDue - bDue;

    return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  };

  const columns = {} as Record<MainPipelineStage, PipelineCard[]>;
  const stageCounts = {} as Record<MainPipelineStage, number>;
  for (const key of MAIN_STAGE_KEYS) {
    columns[key] = [];
    stageCounts[key] = 0;
  }

  const waitlisted: PipelineCard[] = [];
  const lost: PipelineCard[] = [];
  const allMainCards: PipelineCard[] = [];

  for (const c of cards) {
    if (c.stage === "waitlisted") {
      waitlisted.push(c);
    } else if (c.stage === "lost") {
      lost.push(c);
    } else if (c.stage !== "closed_duplicate") {
      columns[c.stage].push(c);
      stageCounts[c.stage] += 1;
      allMainCards.push(c);
    }
  }

  for (const key of MAIN_STAGE_KEYS) {
    columns[key].sort(sortCards);
  }
  allMainCards.sort(sortCards);

  waitlisted.sort((a, b) => {
    const gradeCmp = (a.gradeName ?? "").localeCompare(b.gradeName ?? "");
    if (gradeCmp !== 0) return gradeCmp;
    const posA = a.waitlistPosition ?? Number.MAX_SAFE_INTEGER;
    const posB = b.waitlistPosition ?? Number.MAX_SAFE_INTEGER;
    if (posA !== posB) return posA - posB;
    return (a.waitlistedAt ?? a.createdAt).localeCompare(b.waitlistedAt ?? b.createdAt);
  });

  lost.sort((a, b) =>
    (b.closedAt ?? b.updatedAt).localeCompare(a.closedAt ?? a.updatedAt)
  );

  const openCount = MAIN_STAGE_KEYS.filter((k) => k !== "enrolled").reduce(
    (sum, k) => sum + stageCounts[k],
    0
  );

  const capacitiesByGrade: PipelineData["capacitiesByGrade"] = {};
  if (selectedIntakeId) {
    const capRows = await db
      .select()
      .from(capacities)
      .where(eq(capacities.intakeId, selectedIntakeId));
    for (const c of capRows) {
      capacitiesByGrade[c.gradeId] = {
        places: c.places,
        reserved: c.reserved,
        enrolled: c.enrolled,
        available: c.places > 0 ? c.places - c.reserved - c.enrolled : 0,
        overCapacity: c.places > 0 && c.reserved + c.enrolled > c.places,
      };
    }
  }

  return {
    selectedIntakeId,
    selectedIntakeFilter,
    selectedIntakeName,
    noIntakeCount,
    openCount,
    stageCounts,
    columns,
    waitlisted,
    lost,
    allMainCards,
    filterOptions: {
      sections: sectionRows.map((s) => ({ id: s.id, slug: s.slug, name: s.name })),
      intakes: timedIntakes.map((i) => ({ id: i.id, name: i.name, isDefault: i.isDefault })),
      grades: gradeRows.map((g) => ({
        id: g.id,
        name: g.name,
        sectionId: g.sectionId,
        sectionSlug: g.sectionSlug,
      })),
      owners: ownerRows,
      lostReasons: lostReasonRows.map((r) => ({
        id: r.id,
        slug: r.slug,
        label: r.label,
        requiresNote: r.requiresNote,
      })),
      tags: Array.from(allTagsSet).sort(),
    },
    capacitiesByGrade,
  };
}
